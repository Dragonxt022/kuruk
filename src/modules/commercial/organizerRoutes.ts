import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { getSqlite } from '../../core/database/connection';
import { requirePermission } from '../../core/permissions/middleware';
import { requireCapability } from '../../core/capabilities/middleware';
import { stockControlEnabled } from '../../core/config/stockControl';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import { scheduleMenuPublish } from '../../core/menu/publisher';
import { audit } from '../../core/audit/service';
import { assertAuth } from '../../shared/auth';
import { validateBody } from '../../shared/validateBody';
import { analisarProdutos } from './organizer';
import { typeIsActive } from './productTypes';
import { categoryRepository } from './repositories/CategoryRepository';
import { kitItemRepository } from './repositories/KitRepository';
import { productRepository } from './repositories/ProductRepository';

/** Tela Organizar produtos: a análise e uma rota para cada sugestão que dá para aceitar. */
const router = Router();

const id = z.number().int().positive();
const pode = (req: Request, permission: string): boolean => {
  assertAuth(req);
  return req.user.permissions.has(permission);
};

router.get('/', requirePermission('commercial.products.view'), (req, res) => {
  const analise = analisarProdutos(getSqlite());
  res.json({
    ...analise,
    estoque: stockControlEnabled() && pode(req, 'commercial.stock.view') ? analise.estoque : null,
    // Faturamento por produto é relatório de venda: segue a permissão dos relatórios.
    abc: pode(req, 'store.reports.view') ? analise.abc : null,
    listaCategorias: categoryRepository.listAll(),
  });
});

const categoriaSchema = z.object({
  items: z.array(z.object({
    productId: id,
    categoryId: id.nullable().optional(),
    newCategory: z.string().trim().min(1).max(80).optional(),
  })).min(1, 'Informe ao menos um produto.').max(2000),
});

/** Coloca cada produto na categoria aceita, criando a que ainda não existe. */
router.post('/categories', requirePermission('commercial.products.edit'), validateBody(categoriaSchema), (req, res) => {
  const { items } = req.body as z.infer<typeof categoriaSchema>;
  if (items.some((i) => !i.categoryId && !i.newCategory)) {
    res.status(400).json({ error: 'Escolha a categoria do produto.' });
    return;
  }
  const chave = (s: string): string => s.trim().toLocaleLowerCase('pt-BR');
  const existentes = categoryRepository.listAll() as { id: number; name: string }[];
  const porNome = new Map(existentes.map((c) => [chave(c.name), c.id]));
  const porId = new Set(existentes.map((c) => c.id));
  if (items.some((i) => i.categoryId && !porId.has(i.categoryId))) {
    res.status(400).json({ error: 'Categoria não encontrada. Atualize a tela.' });
    return;
  }
  const criaNova = items.some((i) => !i.categoryId && !porNome.has(chave(i.newCategory!)));
  if (criaNova && !pode(req, 'commercial.products.create')) {
    res.status(403).json({ error: 'Permissão negada: commercial.products.create (criar categoria).' });
    return;
  }
  let updated = 0;
  productRepository.transaction(() => {
    for (const i of items) {
      const before = productRepository.findByIdWithColumns(i.productId, 'id, name, category_id');
      if (!before) continue;
      let categoryId = i.categoryId ?? porNome.get(chave(i.newCategory!));
      if (!categoryId) {
        categoryId = categoryRepository.create({ name: i.newCategory!, parent_id: null, uuid: randomUUID() });
        porNome.set(chave(i.newCategory!), categoryId);
        audit(req, 'criar', 'category', categoryId, null, { name: i.newCategory });
      }
      productRepository.update(i.productId, { category_id: categoryId });
      // A variação sem categoria acompanha o produto principal.
      productRepository.rawRun(
        `UPDATE products SET category_id = ?, updated_at = datetime('now')
          WHERE parent_product_id = ? AND category_id IS NULL AND deleted_at IS NULL`, categoryId, i.productId);
      audit(req, 'editar', 'product', i.productId, before, { ...before, category_id: categoryId });
      updated++;
    }
  });
  scheduleMenuPublish();
  res.json({ updated });
});

const juntarSchema = z.object({ keepId: id, removeIds: z.array(id).min(1).max(50) });

/** Junta categorias repetidas: produtos e subcategorias passam para a que fica. */
router.post('/merge-categories', requirePermission('commercial.products.delete'), validateBody(juntarSchema), (req, res) => {
  const { keepId, removeIds } = req.body as z.infer<typeof juntarSchema>;
  const fica = categoryRepository.findById(keepId) as { id: number; parent_id: number | null } | undefined;
  const saem = [...new Set(removeIds)].map((r) => categoryRepository.findByIdWithColumns(r, 'id, name'));
  // Juntar a mãe dentro da própria filha deixaria a categoria que fica sem mãe viva.
  if (!fica || saem.some((c) => !c) || removeIds.includes(keepId) || removeIds.includes(Number(fica.parent_id))) {
    res.status(400).json({ error: 'Não dá para juntar essas categorias. Atualize a tela.' });
    return;
  }
  categoryRepository.transaction(() => {
    for (const c of saem as { id: number; name: string }[]) {
      categoryRepository.migrateProducts(c.id, keepId);
      categoryRepository.updateWhere({ parent_id: c.id }, { parent_id: keepId });
      categoryRepository.softDelete(c.id);
      audit(req, 'excluir', 'category', c.id, c, { migratedTo: keepId });
    }
  });
  scheduleMenuPublish();
  res.json({ merged: saem.length });
});

const vaziasSchema = z.object({ ids: z.array(id).min(1).max(500) });

/** Exclui categorias vazias, conferindo de novo: podem ter ganhado produto com a tela aberta. */
router.post('/remove-empty-categories', requirePermission('commercial.products.delete'), validateBody(vaziasSchema), (req, res) => {
  const pedidas = new Set((req.body as z.infer<typeof vaziasSchema>).ids);
  const vazias = analisarProdutos(getSqlite()).categorias.vazias.filter((c) => pedidas.has(c.id));
  categoryRepository.transaction(() => {
    for (const c of vazias) {
      categoryRepository.softDelete(c.id);
      audit(req, 'excluir', 'category', c.id, c, null);
    }
  });
  scheduleMenuPublish();
  res.json({ removed: vazias.length, skipped: pedidas.size - vazias.length });
});

const minimoSchema = z.object({
  items: z.array(z.object({ productId: id, minStock: z.number().positive().finite() })).min(1).max(5000),
});

router.post('/min-stock', requirePermission('commercial.products.edit'), validateBody(minimoSchema), (req, res) => {
  const { items } = req.body as z.infer<typeof minimoSchema>;
  let updated = 0;
  productRepository.transaction(() => {
    for (const i of items) {
      const before = productRepository.findByIdWithColumns(i.productId, 'id, name, min_stock');
      if (!before) continue;
      productRepository.update(i.productId, { min_stock: i.minStock });
      audit(req, 'editar', 'product', i.productId, before, { ...before, min_stock: i.minStock });
      updated++;
    }
  });
  res.json({ updated });
});

const comboSchema = z.object({
  name: z.string().trim().min(1, 'Campo obrigatório: name').max(120),
  priceCents: z.number().int().positive('Informe o preço do combo.'),
  productIds: z.array(id).min(2).max(10),
});

/** Cria o combo e as peças de uma vez: combo sem peça venderia sem baixar estoque. */
router.post(
  '/combos',
  requirePermission('commercial.products.create'),
  requirePermission('commercial.products.price'),
  requirePermission('commercial.products.kits.manage'),
  requireCapability('commercial.kits'),
  validateBody(comboSchema),
  (req, res) => {
    const { name, priceCents, productIds } = req.body as z.infer<typeof comboSchema>;
    if (!typeIsActive('combo')) {
      res.status(400).json({ error: 'O tipo "combo" está desativado em Configurações › Tipos de produto.' });
      return;
    }
    const pecas = [...new Set(productIds)].map((p) => productRepository.findByIdWithColumns(p, 'id, name, category_id, product_type, active')) as
      ({ id: number; category_id: number | null; product_type: string; active: number } | undefined)[];
    if (pecas.length < 2 || pecas.some((p) => !p || !p.active || ['kit', 'combo'].includes(p.product_type))) {
      res.status(400).json({ error: 'Um dos produtos do combo não está mais disponível. Atualize a tela.' });
      return;
    }
    let comboId = 0;
    productRepository.transaction(() => {
      const categoria = (categoryRepository.listAll() as { id: number; name: string }[]).find((c) => /^combos?$/i.test(c.name.trim()));
      comboId = productRepository.create({
        name, unit: 'un', price_cents: priceCents, cost_cents: 0, track_stock: 0, min_stock: 0,
        product_type: 'combo', category_id: categoria?.id ?? pecas[0]!.category_id, uuid: randomUUID(),
      });
      if (settingsRepository.getBool('estoque.auto_sku', false)) productRepository.generateAutoSku(comboId);
      pecas.forEach((p, ordem) => kitItemRepository.create({
        kit_product_id: comboId, component_product_id: p!.id, qty: 1, sort_order: ordem, uuid: randomUUID(),
      }));
      audit(req, 'criar', 'product', comboId, null, { ...productRepository.findDetailed(comboId), componentes: productIds });
    });
    scheduleMenuPublish();
    res.status(201).json({ id: comboId, name });
  },
);

export default router;
