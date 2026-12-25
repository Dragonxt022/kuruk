import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../../core/permissions/middleware';
import { requireCapability } from '../../core/capabilities/middleware';
import { validateBody } from '../../shared/validateBody';
import { createSaleSchema } from '../../shared/schemas';
import { createCondicional, getCondicional, listCondicionais, returnCondicional, settleCondicional } from './condicional';

const createSchema = z.object({
  customerId: z.number().int().positive('Escolha o cliente.'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a data para o cliente voltar.'),
  notes: z.string().max(500).optional(),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    qty: z.number().positive('Quantidade deve ser positiva.'),
  })).min(1, 'Condicional sem peças.'),
});

const router = Router();
router.use(requireCapability('condicional.vendas'));

router.get('/', requirePermission('store.sales.create'), (req, res) => {
  res.json(listCondicionais(String(req.query.status ?? '')));
});

router.get('/:id', requirePermission('store.sales.create'), (req, res) => {
  const row = getCondicional(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Condicional não encontrada.' });
  res.json(row);
});

router.post('/', requirePermission('store.sales.create'), validateBody(createSchema), (req, res) => {
  const r = createCondicional(req, req.body);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.status(201).json({ id: r.id, totalCents: r.totalCents });
});

router.post('/:id/devolver', requirePermission('store.sales.create'), (req, res) => {
  const r = returnCondicional(req, Number(req.params.id));
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
});

router.post('/:id/acerto', requirePermission('store.sales.create'), validateBody(createSaleSchema), (req, res) => {
  const r = settleCondicional(req, Number(req.params.id), req.body, {
    // Mesma trava do orçamento: só quem pode dar desconto muda o preço combinado.
    allowPriceOverride: req.user?.permissions.has('store.sales.discount') ?? false,
  });
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.status(201).json(r);
});

export default router;
