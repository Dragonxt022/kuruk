import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { requirePermission, requireAnyPermission } from '../../core/permissions/middleware';
import { requireCapability } from '../../core/capabilities/middleware';
import { hasCapability } from '../../core/capabilities/service';
import { audit } from '../../core/audit/service';
import { isAcceptableProductBarcode, generateInternalBarcode } from '../../shared/barcode';
import { assertAuth } from '../../shared/auth';
import { validateBody } from '../../shared/validateBody';
import { createProductSchema, updateProductSchema } from '../../shared/schemas';
import { moveStockRaw } from './stock';
import { stockControlEnabled } from '../../core/config/stockControl';
import { resolveMany } from './pricing';
import { validateImageBuffer } from '../../core/catalog/imageValidation';
import { runSync } from '../../core/sync/engine';
import { scheduleMenuPublish } from '../../core/menu/publisher';
import { autofillMissingProductImages } from './productImageAutofill';
import {
  productImagesDir, saveLocalProductImage, queueProductImageSubmission, trySubmitPending,
  backfillMenuImageSubmissions, cloudBaseUrl, cloudAuthHeaders,
} from '../../core/catalog/submissionQueue';
import { getWebImageConfig, searchWebImages, fetchExternalImage } from '../../core/catalog/webImageSearch';
import { productRepository } from './repositories/ProductRepository';
import { productBarcodeRepository } from './repositories/ProductBarcodeRepository';
import { kitItemRepository } from './repositories/KitRepository';
import { recipeItemRepository } from './repositories/RecipeRepository';
import { productAttributeRepository, productAttributeValueRepository, productVariantValueRepository } from './repositories/AttributeRepository';
import { priceListRepository, priceListItemRepository } from './repositories/PriceListRepository';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import { getService, hasService } from '../../core/services/registry';
import type { FoodserviceKitchenService } from '../foodservice/setup';
import { typeControlsStock, typeIsActive } from './productTypes';
import { createLogger } from '../../core/logger';

const log = createLogger('submit');
const logCardapio = createLogger('cardapio-online');

const router = Router();

/**
 * Sinaliza na vitrine quais produtos geram pedido na cozinha. Vem pelo serviço do
 * foodservice (regra de cross-module): o módulo pode não estar instalado e a tabela
 * `kitchen_routing` nem existir — nesse caso todo produto fica com `false`.
 */
function withKitchenFlags(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const semCozinha = () => rows.map((row) => ({ ...row, goes_to_kitchen: false }));
  if (!rows.length || !hasService('foodservice.kitchen')) return semCozinha();
  try {
    const kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen');
    const ids = rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
    const routed = new Set(kitchen.findRoutedProductIds(ids));
    return rows.map((row) => ({ ...row, goes_to_kitchen: routed.has(Number(row.id)) }));
  } catch {
    return semCozinha();
  }
}

// Havia aqui uma cópia morta de PRODUCT_COLS (zero usos): as listagens usam a de
// `repositories/ProductRepository.ts`. Removida porque é uma armadilha — quem precisa
// expor uma coluna nova edita esta, e a consulta real continua sem ela.

/** Campos fiscais aceitos na gravação em lote (módulo fiscal). */
const FISCAL_FIELDS = ['ncm', 'cest', 'csosn', 'cst', 'origem', 'unit_fiscal'] as const;

/**
 * Normaliza os dados fiscais que vieram junto do cadastro do produto (aba Avançado).
 * Campos ausentes ficam fora do patch; string vazia limpa. As mesmas regras de tamanho
 * do endpoint em lote valem aqui, para o formulário não gravar NCM pela metade.
 */
function fiscalFieldsFromBody(b: Record<string, unknown>): { error?: string; patch: Record<string, unknown> } {
  const patch: Record<string, unknown> = {};
  if (b.ncm !== undefined) {
    const ncm = String(b.ncm ?? '').replace(/\D/g, '');
    if (ncm && ncm.length !== 8) return { error: 'NCM deve ter 8 dígitos.', patch: {} };
    patch.ncm = ncm || null;
  }
  if (b.cest !== undefined) {
    const cest = String(b.cest ?? '').replace(/\D/g, '');
    if (cest && cest.length !== 7) return { error: 'CEST deve ter 7 dígitos.', patch: {} };
    patch.cest = cest || null;
  }
  if (b.csosn !== undefined) patch.csosn = String(b.csosn ?? '').replace(/\D/g, '').slice(0, 3) || null;
  if (b.cst !== undefined) patch.cst = String(b.cst ?? '').replace(/\D/g, '').slice(0, 3) || null;
  if (b.origem !== undefined) {
    patch.origem = b.origem === null || b.origem === '' ? null : Number(b.origem);
  }
  if (b.unitFiscal !== undefined) {
    patch.unit_fiscal = String(b.unitFiscal ?? '').trim().toUpperCase().slice(0, 6) || null;
  }
  return { patch };
}

function autoSkuEnabled(): boolean {
  return settingsRepository.getBool('estoque.auto_sku', false);
}

/**
 * Um produto `variante` só é vendável depois que as filhas são geradas, e todo o caminho da
 * geração (atributos, valores, generate-variants) está atrás de `commercial.variantes`. Sem
 * esta checagem dava para criar o produto-pai com o recurso desligado e ficar preso: o
 * cadastro salva, mas cada tela seguinte responde 403 e o produto nunca chega ao PDV.
 *
 * Fica no handler, e não em `requireCapability`, porque a rota é a mesma do produto simples —
 * é o tipo que exige o recurso, não o endpoint. A mensagem segue o formato que
 * `handleApiError` (partials/capability-gate.ejs) reconhece para oferecer "Ativar agora".
 */
function variantCapabilityError(productType: unknown): string | null {
  if (String(productType) !== 'variante' || hasCapability('commercial.variantes')) return null;
  return 'Recurso desativado: commercial.variantes';
}

/**
 * Monta o patch de `qty`/`sort_order` só com o que veio no corpo — e devolve `null` se não
 * veio nada, para quem chama responder 400 em vez de rodar um UPDATE vazio.
 *
 * Existe porque `BaseRepository.update` grava TODA chave que recebe, inclusive `null`
 * (ver `src/core/database/repository.ts`). Montar o patch com os dois campos sempre e
 * completar com `null` o que faltou parece inofensivo, mas `qty` e `sort_order` são
 * NOT NULL em `kit_items` e `product_recipe_items`: como as telas mandam só `{ qty }`,
 * TODA alteração de quantidade estourava SQLITE_CONSTRAINT_NOTNULL. O mesmo defeito estava
 * em `PUT /attributes/:attrId/values/:id` — lá o sintoma que o lojista via era "não
 * consigo editar o valor, só apagar e criar de novo".
 *
 * Regra geral para updates parciais no Kuruk: campo ausente é campo NÃO TOCADO. Só mande
 * `null` quando a intenção for realmente apagar o valor da coluna.
 */
/** Quantidade de componente/insumo: número maior que zero (decimal vale: 0,3 kg). */
function isValidQty(v: unknown): boolean {
  const n = Number(v);
  return Number.isFinite(n) && n > 0;
}
const QTY_ERROR = 'Quantidade deve ser um número maior que zero.';

function qtyAndOrderPatch(body: unknown): Record<string, unknown> | null {
  const { qty, sortOrder } = (body ?? {}) as { qty?: unknown; sortOrder?: unknown };
  const patch: Record<string, unknown> = {};
  if (qty !== undefined && qty !== null) patch.qty = Number(qty);
  if (patch.qty !== undefined && !isValidQty(patch.qty)) return { invalidQty: true };
  if (sortOrder !== undefined && sortOrder !== null) patch.sort_order = Math.round(Number(sortOrder));
  return Object.keys(patch).length ? patch : null;
}

function friendlyUniqueError(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (!msg.includes('UNIQUE constraint failed')) return null;
  if (msg.includes('products.barcode')) return 'Código de barras já cadastrado em outro produto.';
  if (msg.includes('products.sku')) return 'SKU já cadastrado em outro produto.';
  return null;
}

function deleteLocalImageIfOwned(imageUrl: string | null | undefined): void {
  if (!imageUrl || !imageUrl.startsWith('/uploads/products/')) return;
  // A mesma foto pode estar em outro produto (cópia de produto, foto reaproveitada pelo
  // código de barras): só apaga o arquivo quando ninguém mais usa.
  const emUso = productRepository.rawOne(
    'SELECT 1 AS x FROM products WHERE image_url = ? AND deleted_at IS NULL LIMIT 1', imageUrl,
  );
  if (emUso) return;
  try {
    fs.unlinkSync(path.join(productImagesDir(), path.basename(imageUrl)));
  } catch {
    // arquivo já não existe / já foi limpo — sem problema
  }
}

function findExistingProductImage(b: Record<string, unknown>): string | null {
  const barcode = b.barcode ? String(b.barcode).trim() : null;
  const sku = b.sku ? String(b.sku).trim() : null;
  const name = b.name ? String(b.name).trim() : null;

  if (!barcode && !sku && !name) return null;

  const where: string[] = ['p.deleted_at IS NULL', 'p.image_url IS NOT NULL', 'p.image_url != \'\''];
  const params: unknown[] = [];

  if (barcode) {
    where.push('p.barcode = ?');
    params.push(barcode);
  } else if (sku) {
    where.push('p.sku = ?');
    params.push(sku);
  } else if (name) {
    where.push('p.name = ?');
    params.push(name);
  }

  const row = productRepository.rawOne(
    `SELECT p.image_url FROM products p WHERE ${where.join(' AND ')} ORDER BY p.updated_at DESC LIMIT 1`,
    ...params,
  ) as { image_url: string } | undefined;

  return row?.image_url ?? null;
}

/** Id do Cloud embutido na URL antiga do proxy local `/…/products/catalog-image/<id>`. */
function catalogImageIdFromUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  const m = /\/catalog-image\/(\d+)/.exec(url);
  return m ? Number(m[1]) : null;
}

function prepareProductImage(b: Record<string, unknown>): {
  imageUrl?: string | null; buf?: Buffer; submit?: boolean; catalogImageId?: number | null; error?: string;
} {
  if (b.removeImage) return { imageUrl: null, catalogImageId: null };
  if (b.imageUrl) {
    const url = String(b.imageUrl);
    return { imageUrl: url, catalogImageId: catalogImageIdFromUrl(url) };
  }
  if (b.imageBase64) {
    let buf: Buffer;
    try {
      buf = Buffer.from(String(b.imageBase64), 'base64');
    } catch {
      return { error: 'Imagem inválida.' };
    }
    const check = validateImageBuffer(buf);
    if (!check.ok) return { error: check.error };
    const imageUrl = saveLocalProductImage(buf, check.format);
    // O id vem quando o lojista escolhe uma sugestão do banco de imagens: os bytes foram
    // baixados e são salvos como um upload comum, mas a foto JÁ existe no Cloud.
    const picked = Number(b.catalogImageId);
    return {
      imageUrl,
      buf,
      submit: b.submitToCatalog !== false,
      catalogImageId: Number.isInteger(picked) && picked > 0 ? picked : null,
    };
  }
  const fallbackImage = findExistingProductImage(b);
  if (fallbackImage) return { imageUrl: fallbackImage };
  return {};
}

router.get('/products', requireAnyPermission('commercial.products.view', 'commercial.products.search'), (req, res) => {
  const q = String(req.query.q ?? '').trim();
  const includeParents = req.query.includeParents === 'true';
  // Limite opcional: o PDV pede uma lista curta (busca rápida) sem travar em catálogo grande.
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : undefined;
  // ids=1,2,3: o PDV confere o carrinho restaurado sem baixar o catálogo inteiro.
  const rawIds = String(req.query.ids ?? '').trim();
  if (rawIds) {
    const ids = [...new Set(rawIds.split(',').map((v) => Number(v.trim())).filter((v) => Number.isInteger(v) && v > 0))]
      .slice(0, 200);
    res.json(withKitchenFlags(productRepository.listSellableByIds(ids)));
    return;
  }
  // scope=sellable: lista sem busca que INCLUI as variantes filhas (listTopLevel as exclui).
  if (!q && req.query.scope === 'sellable') {
    res.json(withKitchenFlags(productRepository.listSellable()));
    return;
  }
  // scope=favorites: grade de acesso rápido do PDV (produtos marcados como favoritos).
  if (!q && req.query.scope === 'favorites') {
    res.json(withKitchenFlags(productRepository.listFavorites(limit ?? 40)));
    return;
  }
  if (includeParents) {
    if (q) {
      res.json(withKitchenFlags(productRepository.searchAll(q, limit)));
    } else {
      res.json(withKitchenFlags(productRepository.listAll()));
    }
  } else {
    if (q) {
      res.json(withKitchenFlags(productRepository.search(q, limit)));
    } else {
      res.json(withKitchenFlags(productRepository.listTopLevel()));
    }
  }
});

/**
 * Quantas sugestões a tela mostra. Era 3; subiu para 6 junto com a chegada da busca
 * externa (o catálogo do Cloud também passou a devolver 6 — ver CATALOG_SEARCH_LIMIT).
 */
const IMAGE_SUGGESTION_LIMIT = 6;

/**
 * Uma sugestão pronta para a tela. `url`/`thumb` são SEMPRE URLs locais (proxy), porque a
 * CSP da tela só permite `img-src 'self'` — a imagem externa nunca é buscada pelo
 * navegador. `srcUrl`/`srcThumb` guardam a URL original (só nas sugestões da web) para o
 * "aprendizado" global no Cloud, que precisa do endereço real, não do proxy.
 */
interface ImageSuggestion {
  id: number;
  name: string;
  url: string;
  thumb: string;
  source: 'catalog' | 'web';
  srcUrl?: string;
  srcThumb?: string;
}

/** URL do proxy local que baixa a imagem externa (mesmo host → CSP satisfeita). */
function webImageProxyUrl(u: string): string {
  return `/api/commercial/products/web-image?u=${encodeURIComponent(u)}`;
}

/** Busca as imagens aprovadas do banco de imagens do Kuruk Cloud (o "sugestor local"). */
async function fetchCloudCatalog(
  base: string, auth: Record<string, string>, q: string, barcode?: string,
): Promise<ImageSuggestion[]> {
  const barcodeParam = barcode ? `&barcode=${encodeURIComponent(barcode)}` : '';
  const r = await fetch(`${base}/api/catalog/search?q=${encodeURIComponent(q)}${barcodeParam}`, {
    headers: auth, signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) {
    // Um 403 de plano ou 401 de credencial precisa chegar com o motivo, senão fica
    // indistinguível de queda de rede. Só o `message` da resposta sobe para a tela.
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Banco de imagens respondeu ${r.status}.`);
  }
  const rows = (await r.json()) as { id: number; name: string }[];
  return rows.map((it) => ({
    id: it.id,
    name: it.name,
    url: `/api/commercial/products/catalog-image/${it.id}`,
    thumb: `/api/commercial/products/catalog-image/${it.id}`,
    source: 'catalog' as const,
  }));
}

/**
 * Busca externa centralizada no Cloud (Pexels): o cliente NÃO configura chave. O Cloud
 * verifica o banco de imagens primeiro e só chama a API quando não há resultado, com cache
 * e limite próprios. `configured: false` = admin não ligou a busca em Configurações.
 */
async function fetchCloudExternal(
  base: string, auth: Record<string, string>, q: string,
): Promise<ImageSuggestion[]> {
  const r = await fetch(`${base}/api/catalog/external-search?q=${encodeURIComponent(q)}`, {
    headers: auth, signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Busca externa respondeu ${r.status}.`);
  const data = (await r.json()) as {
    results?: { url: string; thumb: string; title: string }[];
    configured?: boolean;
  };
  if (!data.configured) return [];
  return (data.results ?? []).map((it) => ({
    id: 0,
    name: it.title ?? '',
    url: webImageProxyUrl(it.url),
    thumb: webImageProxyUrl(it.thumb || it.url),
    source: 'web' as const,
    srcUrl: it.url,
    srcThumb: it.thumb || it.url,
  }));
}

/** Sugestões da web que outras empresas já escolheram para este termo (ranking global). */
async function fetchCloudWebPicks(
  base: string, auth: Record<string, string>, q: string,
): Promise<ImageSuggestion[]> {
  const r = await fetch(`${base}/api/catalog/web-search?q=${encodeURIComponent(q)}`, {
    headers: auth, signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return [];
  const rows = (await r.json()) as { id: number; url: string; thumb: string | null; title: string | null }[];
  return rows.map((it) => ({
    id: it.id,
    name: it.title ?? '',
    url: webImageProxyUrl(it.url),
    thumb: webImageProxyUrl(it.thumb || it.url),
    source: 'web' as const,
    srcUrl: it.url,
    srcThumb: it.thumb || it.url,
  }));
}

router.get('/products/image-search', requirePermission('commercial.products.view'), async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < 3) {
    res.json({ results: [], error: 'Digite ao menos 3 letras para buscar.' });
    return;
  }
  // Código de barras do produto que está sendo editado: casa a foto exata, sem depender do nome.
  const barcode = String(req.query.barcode ?? '').trim();

  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  const hasCloud = !!(base && auth);

  // Camada 1+2 — sugestor local (banco de imagens do Kuruk Cloud): catálogo aprovado e
  // escolhas da web já registradas, ambas já ranqueadas por popularidade no servidor.
  let catalog: ImageSuggestion[] = [];
  let webCached: ImageSuggestion[] = [];
  let cloudFailed = false;
  let cloudError = '';
  if (base && auth) {
    try {
      [catalog, webCached] = await Promise.all([
        fetchCloudCatalog(base, auth, q, barcode),
        fetchCloudWebPicks(base, auth, q),
      ]);
    } catch (e) {
      cloudFailed = true;
      cloudError = e instanceof Error ? e.message : '';
    }
  }

  const merged: ImageSuggestion[] = [];
  const seen = new Set<string>();
  const add = (list: ImageSuggestion[]): void => {
    for (const s of list) {
      if (merged.length >= IMAGE_SUGGESTION_LIMIT) return;
      const key = s.source === 'catalog' ? `c${s.id}` : `w${s.srcUrl ?? s.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(s);
    }
  };
  // Curadoria do Kuruk e escolhas comprovadas primeiro; a busca externa preenche o resto.
  add(catalog);
  add(webCached);

  // Camada 3 — busca externa centralizada no Cloud (Pexels). Só quando ainda há espaço.
  // Fallback: chave local (Brave) para instalações que ainda não usam a config central.
  const externalConfigured = !!getWebImageConfig();
  let externalFailed = false;
  if (merged.length < IMAGE_SUGGESTION_LIMIT) {
    let fresh: ImageSuggestion[] = [];
    if (base && auth) {
      try {
        fresh = await fetchCloudExternal(base, auth, q);
      } catch {
        // Cloud sem busca externa configurada ou fora do ar: tenta a chave local abaixo.
      }
    }
    if (!fresh.length && externalConfigured) {
      try {
        const local = await searchWebImages(q, IMAGE_SUGGESTION_LIMIT);
        fresh = local.map((it) => ({
          id: 0,
          name: it.title,
          url: webImageProxyUrl(it.imageUrl),
          thumb: webImageProxyUrl(it.thumbUrl),
          source: 'web' as const,
          srcUrl: it.imageUrl,
          srcThumb: it.thumbUrl,
        }));
      } catch {
        externalFailed = true;
      }
    }
    add(fresh);
  }

  const noLocal = (!hasCloud || cloudFailed) && catalog.length === 0 && webCached.length === 0;
  const offline = merged.length === 0 && noLocal && (!externalConfigured || externalFailed);
  // `message` (e não `error`): a chave `error` faz o envelope de resposta virar
  // `success:false` (ver shared/responseEnvelope.ts) — aqui é só um aviso da tela.
  const payload: { results: ImageSuggestion[]; offline: boolean; message?: string } = {
    results: merged,
    offline,
  };
  if (offline) payload.message = cloudError || 'Sugestões indisponíveis agora.';
  res.json(payload);
});

router.post('/products/image-learn', requirePermission('commercial.products.view'), async (req, res) => {
  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  const imageId = Number(req.body?.imageId);
  const name = String(req.body?.name ?? '').trim();
  if (!base || !auth || !Number.isInteger(imageId) || imageId <= 0 || name.length < 3) {
    res.json({ ok: false });
    return;
  }
  try {
    await fetch(`${base}/api/catalog/learn`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageId, name }),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    // best-effort: aprender o alias não pode atrapalhar a escolha da imagem.
  }
  res.json({ ok: true });
});

/**
 * Aprende uma escolha da WEB (imagem da busca externa) para um termo: alimenta o ranking global
 * no Cloud, que reapresenta primeiro as imagens que já deram certo para o mesmo nome —
 * em qualquer empresa. Anônimo e best-effort.
 */
router.post('/products/image-web-learn', requirePermission('commercial.products.view'), async (req, res) => {
  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  const term = String(req.body?.term ?? '').trim();
  const url = String(req.body?.url ?? '').trim();
  const thumb = req.body?.thumb != null ? String(req.body.thumb) : null;
  const title = req.body?.title != null ? String(req.body.title) : null;
  // Nome real do produto e código de barras: o Cloud usa ao enfileirar a imagem na curadoria.
  const name = req.body?.name != null ? String(req.body.name) : null;
  const barcode = req.body?.barcode != null ? String(req.body.barcode) : null;
  if (!base || !auth || term.length < 3 || !/^https?:\/\//i.test(url)) {
    res.json({ ok: false });
    return;
  }
  try {
    await fetch(`${base}/api/catalog/web-pick`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ term, url, thumb, title, name, barcode }),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    // best-effort: registrar a escolha não pode atrapalhar o cadastro.
  }
  res.json({ ok: true });
});

/**
 * Proxy local para uma imagem da web. O navegador nunca acessa o host externo: o
 * servidor baixa (com guarda SSRF, ver webImageSearch.fetchExternalImage) e devolve os
 * bytes. Mantém a CSP (`img-src 'self'`) fechada e evita CORS/mixed-content.
 */
router.get('/products/web-image', requirePermission('commercial.products.view'), async (req, res) => {
  const raw = String(req.query.u ?? '');
  if (!raw) {
    res.status(400).end();
    return;
  }
  const img = await fetchExternalImage(raw);
  if (!img) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', img.contentType);
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  res.send(img.buf);
});

router.post('/products/images/autofill', requirePermission('commercial.products.edit'), async (req, res) => {
  /**
   * Preenche em lote a foto de produtos SEM imagem (ver productImageAutofill.ts).
   * `scope` diz a aba ativa na tela: 'produtos' (padrão) ou 'complementos' — o mesmo
   * endpoint atende as duas, cada rodada varre só o escopo pedido.
   * Sem gate de plano: a camada local é offline e a busca na nuvem não exige assinatura.
   */
  try {
    const scope = req.body?.scope === 'complementos' ? 'complementos' : 'produtos';
    const result = await autofillMissingProductImages(scope);
    audit(req, 'preencher_imagens_auto', 'product', undefined, null, { ...result, scope });
    res.json(result);
  } catch (e) {
    log.error('falha no autofill de imagens', e);
    res.status(500).json({ error: 'Falha ao preencher imagens. Tente novamente.' });
  }
});

router.get('/products/catalog-image/:id', requirePermission('commercial.products.view'), async (req, res) => {
  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  if (!base || !auth) {
    res.status(404).end();
    return;
  }
  try {
    const r = await fetch(`${base}/api/catalog/image/${encodeURIComponent(String(req.params.id))}`, {
      headers: auth, signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      res.status(r.status).end();
      return;
    }
    res.setHeader('Content-Type', r.headers.get('content-type') ?? 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.status(502).end();
  }
});

/** Sinal interno para desfazer o cadastro quando o estoque inicial é recusado. */
class InitialStockRejected extends Error {}

router.post('/products', requirePermission('commercial.products.create'), validateBody(createProductSchema), (req, res) => {
  assertAuth(req);
  const b = req.body;
  // Valida o fiscal antes de qualquer efeito colateral (ex.: gravar a foto enviada).
  const fiscal = fiscalFieldsFromBody(b);
  if (fiscal.error) {
    res.status(400).json({ error: fiscal.error });
    return;
  }
  if (b.priceCents != null && !req.user.permissions.has('commercial.products.price')) {
    res.status(403).json({ error: 'Permissão negada: commercial.products.price (definir preço).' });
    return;
  }
  if (b.barcode && !isAcceptableProductBarcode(String(b.barcode))) {
    res.status(400).json({ error: 'Código de barras inválido (dígito verificador não confere).' });
    return;
  }
  const img = prepareProductImage(b);
  if (img.error) {
    res.status(400).json({ error: img.error });
    return;
  }
  const productType = String(b.productType ?? 'fisico');
  const capError = variantCapabilityError(productType);
  if (capError) {
    res.status(403).json({ error: capError });
    return;
  }
  if (!typeIsActive(productType)) {
    res.status(400).json({ error: `Tipo de produto "${productType}" está desativado em Configurações › Tipos de produto.` });
    return;
  }
  /**
   * Campos de estoque só valem para quem tem saldo próprio. O formulário mantém o que foi
   * digitado quando a pessoa troca de tipo (ex.: preenche o estoque inicial em "Simples" e
   * muda para "Variantes"); recusar o cadastro por causa disso deixava a pessoa presa,
   * tendo que voltar ao tipo antigo só para apagar o número. Aqui eles são descartados.
   */
  const trackStock = !typeControlsStock(productType) ? 0 : (b.trackStock === false ? 0 : 1);
  const controlaLote = trackStock && b.controlaLote === true ? 1 : 0;
  const minStock = trackStock ? (b.minStock ?? 0) : 0;
  const initialStock = trackStock && stockControlEnabled() && b.initialStock != null && Number(b.initialStock) > 0
    ? Number(b.initialStock)
    : 0;
  // Permissão do estoque inicial é conferida ANTES de gravar: antes o produto era criado e
  // só depois vinha o 403, e tentar de novo duplicava o cadastro.
  if (initialStock > 0 && !req.user.permissions.has('commercial.stock.move')) {
    res.status(403).json({ error: 'Permissão negada: commercial.stock.move (estoque inicial).' });
    return;
  }
  let info: { lastInsertRowid: number | bigint } = { lastInsertRowid: 0 };
  let initialStockError: string | null = null;
  try {
    // Produto + estoque inicial numa transação só: se a entrada for recusada (ex.: lote
    // obrigatório), nada fica gravado e a pessoa pode corrigir e salvar de novo.
    productRepository.transaction(() => {
      info = productRepository.rawRun(
        `INSERT INTO products (name, description, sku, barcode, category_id, unit, price_cents, cost_cents, track_stock, min_stock, image_url, catalog_image_id, product_type, controla_lote, ncm, cest, csosn, cst, origem, unit_fiscal, uuid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        b.name, b.description ?? null, b.sku ?? null, b.barcode ?? null, b.categoryId ?? null,
        b.unit ?? 'un', Math.round(b.priceCents ?? 0), Math.round(b.costCents ?? 0),
        trackStock, minStock, img.imageUrl ?? null, img.catalogImageId ?? null, productType, controlaLote,
        fiscal.patch.ncm ?? null, fiscal.patch.cest ?? null, fiscal.patch.csosn ?? null,
        fiscal.patch.cst ?? null, fiscal.patch.origem ?? null, fiscal.patch.unit_fiscal ?? null,
        randomUUID(),
      );
      if (initialStock > 0) {
        const move = moveStockRaw(req, Number(info.lastInsertRowid), 'entrada', initialStock, 'estoque inicial');
        if (!move.ok) {
          initialStockError = move.error;
          throw new InitialStockRejected();
        }
      }
    });
  } catch (e) {
    if (e instanceof InitialStockRejected) {
      res.status(400).json({ error: initialStockError ?? 'Estoque inicial recusado.' });
      return;
    }
    const friendly = friendlyUniqueError(e);
    if (!friendly) throw e;
    res.status(409).json({ error: friendly });
    return;
  }
  const newId = Number(info.lastInsertRowid);
  if (img.buf && img.submit) {
    queueProductImageSubmission(newId, String(b.name), img.imageUrl!, img.buf, b.barcode ?? null);
    trySubmitPending().catch((e) => log.error('erro ao enviar imagem', e));
  }
  if (!b.sku && autoSkuEnabled()) {
    productRepository.generateAutoSku(newId);
  }
  const created = productRepository.findDetailed(newId);
  audit(req, 'criar', 'product', newId, null, created);
  scheduleMenuPublish();
  res.status(201).json(created);
});

/**
 * Gravação em lote dos dados fiscais (NCM, CEST, CSOSN/CST, origem, unidade tributável).
 *
 * Existe separado do `PUT /products/:id` porque o caso de uso é outro: um lojista que vai
 * emitir nota precisa preencher NCM em centenas de produtos de uma vez, e abrir o
 * formulário completo produto a produto seria inviável. Só os campos fiscais são aceitos —
 * nome, preço e estoque continuam passando pelo caminho normal, com as validações deles.
 *
 * Campo ausente no patch fica como está; string vazia limpa (o lojista precisa conseguir
 * apagar um CEST posto por engano).
 */
router.put('/products/fiscal', requirePermission('commercial.products.edit'), (req, res) => {
  const bodyIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(bodyIds.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0))];
  const patch = (req.body?.patch ?? {}) as Record<string, unknown>;
  if (!ids.length) {
    res.status(400).json({ error: 'Informe ao menos um produto.' });
    return;
  }

  const fields = FISCAL_FIELDS.filter((f) => patch[f] !== undefined);
  if (!fields.length) {
    res.status(400).json({ error: 'Nenhum campo fiscal informado.' });
    return;
  }

  const ncm = patch.ncm !== undefined ? String(patch.ncm ?? '').replace(/\D/g, '') : null;
  if (ncm && ncm.length !== 8) {
    res.status(400).json({ error: 'NCM deve ter 8 dígitos.' });
    return;
  }
  const cest = patch.cest !== undefined ? String(patch.cest ?? '').replace(/\D/g, '') : null;
  if (cest && cest.length !== 7) {
    res.status(400).json({ error: 'CEST deve ter 7 dígitos.' });
    return;
  }

  const values: Record<string, unknown> = {
    ncm: ncm || null,
    cest: cest || null,
    csosn: patch.csosn !== undefined ? String(patch.csosn ?? '').trim() || null : null,
    cst: patch.cst !== undefined ? String(patch.cst ?? '').trim() || null : null,
    origem: patch.origem !== undefined && patch.origem !== '' ? Number(patch.origem) : null,
    unit_fiscal: patch.unit_fiscal !== undefined ? String(patch.unit_fiscal ?? '').trim() || null : null,
  };

  const sets = fields.map((f) => `${f} = ?`).join(', ');
  const params = fields.map((f) => values[f]);
  let updated = 0;
  productRepository.transaction(() => {
    for (const id of ids) {
      const before = productRepository.findByIdWithColumns(id, 'id, name, ncm, cest, csosn, cst, origem, unit_fiscal');
      if (!before) continue;
      productRepository.rawRun(
        `UPDATE products SET ${sets}, updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`,
        ...params,
        id,
      );
      const after = productRepository.findByIdWithColumns(id, 'id, name, ncm, cest, csosn, cst, origem, unit_fiscal');
      audit(req, 'editar', 'product', id, before, after);
      updated++;
    }
  });
  res.json({ updated });
});

router.put('/products/:id', requirePermission('commercial.products.edit'), validateBody(updateProductSchema), (req, res) => {
  assertAuth(req);
  const id = String(req.params.id);
  const before = productRepository.findDetailed(id) as
    | { price_cents: number; image_url: string | null; catalog_image_id: number | null; product_type: string; parent_product_id: number | null }
    | undefined;
  if (!before) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const b = req.body;
  // Valida o fiscal antes de qualquer efeito colateral (ex.: gravar a foto enviada).
  const fiscalUpdate = fiscalFieldsFromBody(b);
  if (fiscalUpdate.error) {
    res.status(400).json({ error: fiscalUpdate.error });
    return;
  }
  if (b.priceCents != null && Math.round(b.priceCents) !== before.price_cents
      && !req.user.permissions.has('commercial.products.price')) {
    res.status(403).json({ error: 'Permissão negada: commercial.products.price (alterar preço).' });
    return;
  }
  if (b.stockQty != null) {
    res.status(400).json({ error: 'Saldo de estoque não é editável: use movimentações (/stock/move).' });
    return;
  }
  // Barcode inválido só é barrado quando o usuário está GRAVANDO um valor novo. Um
  // produto legado (importado antes desta validação) com código inválido continua
  // editável — senão o lojista não consegue nem corrigir o cadastro pelo formulário.
  const beforeBarcode = String((before as unknown as { barcode?: string | null }).barcode ?? '');
  if (b.barcode && String(b.barcode) !== beforeBarcode && !isAcceptableProductBarcode(String(b.barcode))) {
    res.status(400).json({ error: 'Código de barras inválido (dígito verificador não confere).' });
    return;
  }
  const img = prepareProductImage(b);
  if (img.error) {
    res.status(400).json({ error: img.error });
    return;
  }
  const finalImageUrl = img.imageUrl !== undefined ? img.imageUrl : before.image_url;
  // Só troca o vínculo com o banco de imagens quando a foto realmente mudou; salvar o
  // produto sem tocar na imagem não pode perder o id que o cardápio público já usa.
  const imageChanged = img.imageUrl !== undefined && img.imageUrl !== before.image_url;
  const finalCatalogImageId = imageChanged ? (img.catalogImageId ?? null) : before.catalog_image_id;
  // Só barra quem está *mudando* o tipo para variante: um produto que já é variante continua
  // editável mesmo com o recurso desligado depois (senão o dado existente fica inacessível).
  const capErrorUpdate = variantCapabilityError(b.productType);
  if (capErrorUpdate) {
    res.status(403).json({ error: capErrorUpdate });
    return;
  }
  const productType = b.productType ?? (before as unknown as Record<string, unknown>).product_type ?? 'fisico';
  /**
   * Quem não tem saldo próprio é o produto-PAI de variações — a filha ("Camisa - M") é
   * exatamente o item que se conta na prateleira.
   *
   * Pai e filha compartilham `product_type: 'variante'`, então a regra antiga, que olhava só
   * o tipo, zerava o `track_stock` das filhas também. E como salvar o preço de uma variante
   * é um PUT neste mesmo endpoint, bastava digitar o preço na grade para o controle de
   * estoque daquela variante ser desligado sem aviso — depois disso o campo de quantidade
   * aparecia travado e não havia como registrar entrada nenhuma.
   *
   * `parent_product_id` preenchido = é filha, e o track_stock dela é dela.
   */
  const ehPaiDeVariacoes = productType === 'variante' && before.parent_product_id == null;
  // Variante (pai OU filha) tem regra própria: só o pai não tem saldo; a filha tem o dela.
  const semSaldoProprio = ehPaiDeVariacoes || (productType !== 'variante' && !typeControlsStock(productType));
  const trackStock = semSaldoProprio
    ? 0
    : (b.trackStock != null ? (b.trackStock ? 1 : 0) : null);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
  const blankToNull = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v));
  try {
    productRepository.rawRun(
      `UPDATE products SET
         name = COALESCE(?, name),
         description = CASE WHEN ? THEN ? ELSE description END,
         sku = CASE WHEN ? THEN ? ELSE sku END,
         barcode = CASE WHEN ? THEN ? ELSE barcode END,
         category_id = CASE WHEN ? THEN ? ELSE category_id END,
         unit = COALESCE(?, unit),
         price_cents = COALESCE(?, price_cents), cost_cents = COALESCE(?, cost_cents),
         track_stock = COALESCE(?, track_stock), min_stock = COALESCE(?, min_stock),
         controla_lote = COALESCE(?, controla_lote),
         active = COALESCE(?, active), image_url = ?, catalog_image_id = ?, product_type = ?, updated_at = datetime('now')
       WHERE id = ?`,
      b.name ?? null,
      // Campo presente no corpo grava o valor (vazio/null APAGA); ausente fica como está.
      // Antes era COALESCE, e apagar o código de barras, o SKU, a descrição ou a categoria
      // no formulário não tinha efeito: o valor antigo voltava ao salvar.
      has('description') ? 1 : 0, blankToNull(b.description),
      has('sku') ? 1 : 0, blankToNull(b.sku),
      has('barcode') ? 1 : 0, blankToNull(b.barcode),
      has('categoryId') ? 1 : 0, b.categoryId ?? null,
      b.unit ?? null, b.priceCents != null ? Math.round(b.priceCents) : null,
      b.costCents != null ? Math.round(b.costCents) : null,
      trackStock, trackStock === 0 ? null : (b.minStock ?? null),
      trackStock === 0 ? 0 : (b.controlaLote != null ? (b.controlaLote ? 1 : 0) : null),
      b.active != null ? (b.active ? 1 : 0) : null, finalImageUrl, finalCatalogImageId, productType, id,
    );
  } catch (e) {
    const friendly = friendlyUniqueError(e);
    if (!friendly) throw e;
    res.status(409).json({ error: friendly });
    return;
  }
  // Dados fiscais do produto (aba Avançado): grava só o que veio no corpo. Campo
  // ausente continua como está; string vazia limpa.
  const fiscalEntries = Object.entries(fiscalUpdate.patch);
  if (fiscalEntries.length) {
    productRepository.rawRun(
      `UPDATE products SET ${fiscalEntries.map(([column]) => `${column} = ?`).join(', ')},
              updated_at = datetime('now') WHERE id = ?`,
      ...fiscalEntries.map(([, value]) => value), id,
    );
  }
  if (img.imageUrl !== undefined && img.imageUrl !== before.image_url) {
    deleteLocalImageIfOwned(before.image_url);
  }
  if (img.buf && img.submit) {
    const beforeBarcode = (before as unknown as { barcode: string | null }).barcode;
    queueProductImageSubmission(
      Number(id),
      String(b.name ?? (before as unknown as { name: string }).name),
      img.imageUrl!,
      img.buf,
      b.barcode ?? beforeBarcode,
    );
    trySubmitPending().catch((e) => log.error('erro ao enviar imagem', e));
  }
  const after = productRepository.findDetailed(id);
  audit(req, 'editar', 'product', id, before, after);
  scheduleMenuPublish();
  res.json(after);
});

/**
 * Kits/combos e produtos produzidos (ficha técnica) que usam o produto — ou, no caso de uma
 * variante-mãe, qualquer variação dela. Excluir um item usado assim deixava o kit apontando
 * para um produto apagado, sem aviso: a venda do kit baixava estoque de um item fantasma.
 */
function produtosQueUsam(id: number | string, ignorar: Set<string> = new Set()): string[] {
  const rows = productRepository.raw(
    `SELECT DISTINCT p.id, p.name FROM (
       SELECT ki.kit_product_id AS uid, ki.component_product_id AS cid FROM kit_items ki WHERE ki.deleted_at IS NULL
       UNION ALL
       SELECT ri.produced_product_id, ri.input_product_id FROM product_recipe_items ri WHERE ri.deleted_at IS NULL
     ) u
     JOIN products p ON p.id = u.uid AND p.deleted_at IS NULL
     WHERE u.cid = ? OR u.cid IN (SELECT id FROM products WHERE parent_product_id = ? AND deleted_at IS NULL)
     ORDER BY p.name`,
    Number(id), Number(id),
  ) as { id: number; name: string }[];
  return rows.filter((r) => !ignorar.has(String(r.id))).map((r) => r.name);
}

function msgEmUso(nomes: string[]): string {
  const lista = nomes.slice(0, 3).map((n) => `"${n}"`).join(', ') + (nomes.length > 3 ? ` e mais ${nomes.length - 3}` : '');
  return `Este produto é usado em ${lista} (kit, combo ou ficha técnica). Remova-o de lá antes de excluir.`;
}

router.delete('/products/:id', requirePermission('commercial.products.delete'), (req, res) => {
  const id = String(req.params.id);
  const before = productRepository.findByIdWithColumns(id, 'product_type, parent_product_id') as
    | { product_type: string; parent_product_id: number | null }
    | undefined;
  if (!before) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const usadoEm = produtosQueUsam(id);
  if (usadoEm.length) {
    res.status(409).json({ error: msgEmUso(usadoEm) });
    return;
  }
  productRepository.transaction(() => {
    if (before.product_type === 'variante' && before.parent_product_id == null) {
      productRepository.rawRun(
        `UPDATE products SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE parent_product_id = ?`,
        id,
      );
    }
    productRepository.softDelete(id);
  });
  audit(req, 'excluir', 'product', id, before, null);
  scheduleMenuPublish();
  res.json({ ok: true });
});

router.post('/products/bulk-delete', requirePermission('commercial.products.delete'), (req, res) => {
  const bodyIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids: string[] = [...new Set(bodyIds.map((id) => String(id)))];
  if (!ids.length) {
    res.status(400).json({ error: 'Informe ao menos um id.' });
    return;
  }
  const deletedIds: string[] = [];
  const skipped: string[] = [];
  const emUso: string[] = [];
  const idSet = new Set(ids);
  productRepository.transaction(() => {
    for (const id of ids) {
      const before = productRepository.findByIdWithColumns(id, 'name, product_type, parent_product_id') as
        | { name: string; product_type: string; parent_product_id: number | null }
        | undefined;
      if (!before) {
        skipped.push(id);
        continue;
      }
      // Kit/ficha que também está sendo excluído junto não conta.
      if (produtosQueUsam(id, idSet).length) {
        skipped.push(id);
        emUso.push(before.name);
        continue;
      }
      if (before.product_type === 'variante' && before.parent_product_id == null) {
        productRepository.rawRun(
          `UPDATE products SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE parent_product_id = ?`,
          id,
        );
      }
      productRepository.softDelete(id);
      audit(req, 'excluir', 'product', id, before, null);
      deletedIds.push(id);
    }
  });
  scheduleMenuPublish();
  res.json({
    deleted: deletedIds.length, deletedIds, skipped,
    ...(emUso.length ? { warning: `Não excluídos por estarem em kit, combo ou ficha técnica: ${emUso.slice(0, 5).join(', ')}${emUso.length > 5 ? '…' : ''}.` } : {}),
  });
});


router.put('/products/:id/favorite', requirePermission('commercial.products.edit'), (req, res) => {
  const id = String(req.params.id);
  const before = productRepository.findByIdWithColumns(id, 'favorite') as { favorite: number } | undefined;
  if (!before) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const favorite = req.body?.favorite ? 1 : 0;
  productRepository.setFavorite(id, !!favorite);
  const after = productRepository.findDetailed(id);
  audit(req, 'editar', 'product', id, before, after);
  res.json(after);
});

router.put('/products/:id/cardapio-online', requirePermission('commercial.products.edit'), requireCapability('commercial.cardapio_online'), (req, res) => {
  const id = String(req.params.id);
  const before = productRepository.findByIdWithColumns(id, 'visivel_cardapio') as { visivel_cardapio: number } | undefined;
  if (!before) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const visivelCardapio = req.body?.visivelCardapio ? 1 : 0;
  productRepository.setCardapioOnline(id, !!visivelCardapio);
  scheduleMenuPublish(1200);
  // Ao publicar no cardápio, garante que a foto do produto vá para o Cloud (a página
  // pública não consegue ler o arquivo local) — senão o item aparece sem miniatura.
  if (visivelCardapio) {
    try {
      backfillMenuImageSubmissions();
    } catch (e) {
      logCardapio.error('falha ao vincular foto do cardápio', (e as Error).message);
    }
    trySubmitPending().catch((e) => logCardapio.error('falha ao enviar foto do cardápio', (e as Error).message));
  }
  const after = productRepository.findDetailed(id);
  audit(req, 'editar', 'product', id, before, after);
  res.json(after);
  // Publica (ou remove) do cardápio online na hora, sem esperar o lojista lembrar de ir
  // em Configurações → Sincronizar agora. Best-effort: se a nuvem estiver fora do ar ou o
  // plano não incluir sync, falha em silêncio — o próximo "Sincronizar agora" cobre.
  runSync(req).catch((e) => logCardapio.error('falha ao sincronizar', (e as Error).message));
});

router.post('/products/:id/duplicate', requirePermission('commercial.products.create'), (req, res) => {
  const id = String(req.params.id);
  type Source = {
    name: string; description: string | null; category_id: number | null; unit: string; price_cents: number;
    cost_cents: number; track_stock: number; min_stock: number; product_type: string; parent_product_id: number | null;
    controla_lote: number; image_url: string | null; catalog_image_id: number | null; ncm: string | null;
    cest: string | null; csosn: string | null; cst: string | null; origem: number | null; unit_fiscal: string | null;
  };
  const source = productRepository.findByIdWithColumns(id,
    'name, description, category_id, unit, price_cents, cost_cents, track_stock, min_stock, product_type, parent_product_id, '
    + 'controla_lote, image_url, catalog_image_id, ncm, cest, csosn, cst, origem, unit_fiscal',
  ) as Source | undefined;
  if (!source) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  /**
   * A cópia leva tudo que é "do cadastro": dados fiscais (sem eles a cópia não sai em nota),
   * lote, foto, componentes do kit e ficha técnica. Ficam de fora o que identifica o item
   * (código de barras, SKU) e o saldo, que nasce zerado. Antes só iam os campos básicos e
   * a cópia de um kit chegava vazia, sem NCM e sem foto.
   */
  let newId = 0;
  productRepository.transaction(() => {
    const info = productRepository.rawRun(
      `INSERT INTO products (name, description, sku, barcode, category_id, unit, price_cents, cost_cents, track_stock, min_stock,
         product_type, parent_product_id, controla_lote, image_url, catalog_image_id, ncm, cest, csosn, cst, origem, unit_fiscal, uuid)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      `${source.name} (cópia)`, source.description, source.category_id, source.unit,
      source.price_cents, source.cost_cents, source.track_stock, source.min_stock,
      source.product_type ?? 'fisico', source.parent_product_id ?? null, source.controla_lote ?? 0,
      source.image_url, source.catalog_image_id, source.ncm, source.cest, source.csosn, source.cst,
      source.origem, source.unit_fiscal, randomUUID(),
    );
    newId = Number(info.lastInsertRowid);
    const kitRows = productRepository.raw(
      'SELECT component_product_id, qty, sort_order FROM kit_items WHERE kit_product_id = ? AND deleted_at IS NULL',
      Number(id),
    ) as unknown as { component_product_id: number; qty: number; sort_order: number }[];
    for (const k of kitRows) {
      productRepository.rawRun(
        'INSERT INTO kit_items (kit_product_id, component_product_id, qty, sort_order, uuid) VALUES (?, ?, ?, ?, ?)',
        newId, k.component_product_id, k.qty, k.sort_order, randomUUID(),
      );
    }
    const recipeRows = productRepository.raw(
      'SELECT input_product_id, qty, sort_order FROM product_recipe_items WHERE produced_product_id = ? AND deleted_at IS NULL',
      Number(id),
    ) as unknown as { input_product_id: number; qty: number; sort_order: number }[];
    for (const r of recipeRows) {
      productRepository.rawRun(
        'INSERT INTO product_recipe_items (produced_product_id, input_product_id, qty, sort_order, uuid) VALUES (?, ?, ?, ?, ?)',
        newId, r.input_product_id, r.qty, r.sort_order, randomUUID(),
      );
    }
  });
  if (autoSkuEnabled()) productRepository.generateAutoSku(newId);
  const created = productRepository.findDetailed(newId);
  audit(req, 'criar', 'product', newId, null, created);
  scheduleMenuPublish();
  res.status(201).json(created);
});

// `search` (e não só `view`): o operador de PDV pode não ter acesso ao catálogo
// administrativo, mas precisa bipar o código de barras.
/**
 * Bipe. `?all=1` (PDV) devolve a lista de opções, vazia quando não há; `?edit=1` (cadastro)
 * acha também o produto-pai; sem nada, o produto de sempre.
 */
router.get('/products/by-barcode/:code', requireAnyPermission('commercial.products.view', 'commercial.products.search'), (req, res) => {
  if (req.query.all === '1') {
    res.json(withKitchenFlags(productRepository.findSellableByBarcode(String(req.params.code))));
    return;
  }
  if (req.query.edit === '1') {
    const found = productRepository.findForEditByBarcode(String(req.params.code));
    if (found) res.json(withKitchenFlags([found])[0]);
    else res.status(404).json({ error: 'Nenhum produto com este código.' });
    return;
  }
  const row = productRepository.findByBarcode(String(req.params.code));
  if (!row) {
    res.status(404).json({ error: 'Nenhum produto com este código.' });
    return;
  }
  res.json(withKitchenFlags([row])[0]);
});

/** Códigos de barras secundários (caixa/lastro) do produto — gravados pelo importador de
 *  NF-e. Só leitura: o código principal é o `products.barcode`. */
router.get('/products/:id/barcodes', requirePermission('commercial.products.view'), (req, res) => {
  res.json(productBarcodeRepository.listByProduct(Number(req.params.id)));
});

router.post('/products/:id/barcode/generate', requirePermission('commercial.products.edit'), (req, res) => {
  const id = Number(req.params.id);
  const before = productRepository.findDetailed(id);
  if (!before) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const barcode = generateInternalBarcode(id);
  try {
    productRepository.rawRun("UPDATE products SET barcode = ?, updated_at = datetime('now') WHERE id = ?", barcode, id);
  } catch (e) {
    const friendly = friendlyUniqueError(e);
    res.status(409).json({ error: friendly ?? 'Conflito ao gerar código interno — tente novamente.' });
    return;
  }
  const after = productRepository.findDetailed(id);
  audit(req, 'editar', 'product', id, before, after);
  res.json(after);
});

// ---------- Kits & Combos (componentes fixos) ----------
router.get('/products/:id/kit-items', requirePermission('commercial.products.view'), requireCapability('commercial.kits'), (req, res) => {
  res.json(kitItemRepository.listByProduct(Number(req.params.id)));
});

router.post('/products/:id/kit-items', requirePermission('commercial.products.kits.manage'), requireCapability('commercial.kits'), (req, res) => {
  const productId = Number(req.params.id);
  const prod = productRepository.findByIdWithColumns(productId, 'id, product_type, name') as
    | { id: number; product_type: string; name: string } | undefined;
  if (!prod) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  if (prod.product_type !== 'kit' && prod.product_type !== 'combo') {
    res.status(400).json({ error: 'Produto não é do tipo kit/combo.' });
    return;
  }
  const { componentProductId, qty, sortOrder } = req.body ?? {};
  if (!componentProductId) {
    res.status(400).json({ error: 'Campo obrigatório: componentProductId.' });
    return;
  }
  if (qty != null && !isValidQty(qty)) {
    res.status(400).json({ error: QTY_ERROR });
    return;
  }
  if (Number(componentProductId) === productId) {
    res.status(400).json({ error: 'Um kit não pode ser componente dele mesmo.' });
    return;
  }
  const comp = productRepository.findByIdWithColumns(componentProductId, 'id, product_type') as
    | { id: number; product_type: string } | undefined;
  if (!comp) {
    res.status(404).json({ error: 'Componente não encontrado.' });
    return;
  }
  if (comp.product_type === 'kit' || comp.product_type === 'combo') {
    res.status(400).json({ error: 'Kit-dentro-de-kit não é suportado (use produtos simples como componentes).' });
    return;
  }
  const id = kitItemRepository.create({ kit_product_id: productId, component_product_id: componentProductId, qty: Number(qty ?? 1), sort_order: Math.round(Number(sortOrder ?? 0)), uuid: randomUUID() });
  const created = kitItemRepository.findDetailed(id);
  audit(req, 'criar', 'kit_item', id, null, created);
  res.status(201).json(created);
});

router.put('/kit-items/:id', requirePermission('commercial.products.kits.manage'), requireCapability('commercial.kits'), (req, res) => {
  const id = Number(req.params.id);
  const before = kitItemRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Item de kit não encontrado.' });
    return;
  }
  const patch = qtyAndOrderPatch(req.body);
  if (!patch) {
    res.status(400).json({ error: 'Informe ao menos qty ou sortOrder.' });
    return;
  }
  if (patch.invalidQty) {
    res.status(400).json({ error: QTY_ERROR });
    return;
  }
  kitItemRepository.update(id, patch);
  const after = kitItemRepository.findDetailed(id);
  audit(req, 'editar', 'kit_item', id, before, after);
  res.json(after);
});

router.delete('/kit-items/:id', requirePermission('commercial.products.kits.manage'), requireCapability('commercial.kits'), (req, res) => {
  const id = Number(req.params.id);
  const before = kitItemRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Item de kit não encontrado.' });
    return;
  }
  kitItemRepository.softDelete(id);
  audit(req, 'excluir', 'kit_item', id, before, null);
  res.json({ ok: true });
});

// ---------- Ficha técnica (produto produzido) ----------
router.get('/products/:id/recipe-items', requirePermission('commercial.products.view'), requireCapability('commercial.producao'), (req, res) => {
  res.json(recipeItemRepository.listByProduct(Number(req.params.id)));
});

router.post('/products/:id/recipe-items', requirePermission('commercial.products.recipe.manage'), requireCapability('commercial.producao'), (req, res) => {
  const productId = Number(req.params.id);
  const prod = productRepository.findByIdWithColumns(productId, 'id, product_type, name') as
    | { id: number; product_type: string; name: string } | undefined;
  if (!prod) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  if (prod.product_type !== 'produzido') {
    res.status(400).json({ error: 'Produto não é do tipo produzido.' });
    return;
  }
  const { inputProductId, qty, sortOrder } = req.body ?? {};
  if (!inputProductId) {
    res.status(400).json({ error: 'Campo obrigatório: inputProductId.' });
    return;
  }
  if (qty != null && !isValidQty(qty)) {
    res.status(400).json({ error: QTY_ERROR });
    return;
  }
  if (Number(inputProductId) === productId) {
    res.status(400).json({ error: 'Um produto não pode ser insumo dele mesmo.' });
    return;
  }
  const input = productRepository.findByIdWithColumns(inputProductId, 'id, product_type, active, track_stock') as
    | { id: number; product_type: string; active: number; track_stock: number } | undefined;
  if (!input) {
    res.status(404).json({ error: 'Insumo não encontrado.' });
    return;
  }
  if (!input.active) {
    res.status(400).json({ error: 'Insumo inativo não pode ser usado na ficha técnica.' });
    return;
  }
  if (!input.track_stock && stockControlEnabled()) {
    res.status(400).json({ error: 'Insumo não controla estoque - obrigatório para ficha técnica.' });
    return;
  }
  if (input.product_type === 'kit' || input.product_type === 'combo' || input.product_type === 'produzido') {
    res.status(400).json({ error: 'Insumo não pode ser kit, combo ou produzido (use produtos simples).' });
    return;
  }
  const id = recipeItemRepository.create({ produced_product_id: productId, input_product_id: inputProductId, qty: Number(qty ?? 1), sort_order: Math.round(Number(sortOrder ?? 0)), uuid: randomUUID() });
  const created = recipeItemRepository.findDetailed(id);
  audit(req, 'criar', 'product_recipe_item', id, null, created);
  res.status(201).json(created);
});

router.put('/recipe-items/:id', requirePermission('commercial.products.recipe.manage'), requireCapability('commercial.producao'), (req, res) => {
  const id = Number(req.params.id);
  const before = recipeItemRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Item de ficha técnica não encontrado.' });
    return;
  }
  const patch = qtyAndOrderPatch(req.body);
  if (!patch) {
    res.status(400).json({ error: 'Informe ao menos qty ou sortOrder.' });
    return;
  }
  if (patch.invalidQty) {
    res.status(400).json({ error: QTY_ERROR });
    return;
  }
  recipeItemRepository.update(id, patch);
  const after = recipeItemRepository.findDetailed(id);
  audit(req, 'editar', 'product_recipe_item', id, before, after);
  res.json(after);
});

router.delete('/recipe-items/:id', requirePermission('commercial.products.recipe.manage'), requireCapability('commercial.producao'), (req, res) => {
  const id = Number(req.params.id);
  const before = recipeItemRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Item de ficha técnica não encontrado.' });
    return;
  }
  recipeItemRepository.softDelete(id);
  audit(req, 'excluir', 'product_recipe_item', id, before, null);
  res.json({ ok: true });
});

/**
 * SKU da variante gerada a partir do SKU do pai: `CAM-001` + valores `P`/`Preto` → `CAM-001-P-PRETO`.
 * É a mesma convenção do modelo de importação (productsImport.ts), e sem ela a variante só era
 * encontrada no PDV digitando o nome — o campo de busca também aceita SKU e código de barras.
 *
 * Devolve `null` (SKU em branco, editável na tabela de variantes) quando o pai não tem SKU ou
 * quando o candidato já existe: o índice único parcial de `products.sku` derrubaria o INSERT, e
 * perder a geração inteira por causa de um SKU é pior do que gerar sem ele.
 */
function deriveVariantSku(parentSku: string | null, values: string[]): string | null {
  if (!parentSku) return null;
  // NFD separa o acento da letra ("Ó" → "O" + combinante) e o filtro [^A-Z0-9] descarta o
  // combinante junto com espaço e pontuação — daí "Não Lácteo" virar "NAOLACTEO".
  const slug = (s: string) => s.normalize('NFD').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  const parts = values.map(slug).filter(Boolean);
  if (!parts.length) return null;
  const candidate = `${parentSku}-${parts.join('-')}`;
  const taken = productRepository.rawOne(
    'SELECT 1 AS x FROM products WHERE sku = ? AND deleted_at IS NULL',
    candidate,
  );
  return taken ? null : candidate;
}

// ---------- Variantes de produto ----------
router.get('/products/:id/variants', requirePermission('commercial.products.view'), requireCapability('commercial.variantes'), (req, res) => {
  res.json(productRepository.findVariants(Number(req.params.id)));
});

router.post('/products/:id/attributes/generate-variants', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const parentId = Number(req.params.id);
  const parent = productRepository.findDetailed(parentId) as
    | { product_type: string; name: string; sku: string | null; price_cents: number; cost_cents: number }
    | undefined;
  if (!parent) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  if (parent.product_type !== 'variante') {
    res.status(400).json({ error: 'Produto não é do tipo "variante".' });
    return;
  }
  const { attributeValueIds } = req.body ?? {};
  if (!Array.isArray(attributeValueIds) || attributeValueIds.length === 0) {
    res.status(400).json({ error: 'Informe attributeValueIds (array de IDs de valores de atributo).' });
    return;
  }
  const values = productAttributeValueRepository.findByIds(attributeValueIds) as
    { id: number; attribute_id: number; attribute_name: string; value: string }[];
  if (values.length !== attributeValueIds.length) {
    res.status(400).json({ error: 'Um ou mais IDs de valor de atributo inválidos.' });
    return;
  }
  const groups = new Map<number, { attribute_id: number; attribute_name: string; value_id: number; value: string }[]>();
  for (const v of values) {
    const arr = groups.get(v.attribute_id) ?? [];
    arr.push({ attribute_id: v.attribute_id, attribute_name: v.attribute_name, value_id: v.id, value: v.value });
    groups.set(v.attribute_id, arr);
  }
  const combos = cartesian([...groups.values()]);
  const created: number[] = [];
  const skipped: number[] = [];
  productRepository.transaction(() => {
    for (const combo of combos) {
      const valueIds = combo.map((c) => c.value_id).sort();
      const existing = productVariantValueRepository.findExistingCombination(parentId, valueIds);
      if (existing) {
        skipped.push((existing as { product_id: number }).product_id);
        continue;
      }
      const suffix = combo.map((c) => c.value).join(', ');
      const variantName = `${parent.name} - ${suffix}`;
      const variantSku = deriveVariantSku(parent.sku, combo.map((c) => c.value));
      const info = productRepository.rawRun(
        `INSERT INTO products (name, sku, parent_product_id, product_type, category_id, unit, price_cents, cost_cents, track_stock, min_stock, active, uuid)
         VALUES (?, ?, ?, 'variante', (SELECT category_id FROM products WHERE id = ?), (SELECT unit FROM products WHERE id = ?), ?, ?, 1, 0, 1, ?)`,
        variantName, variantSku, parentId, parentId, parentId, parent.price_cents, parent.cost_cents, randomUUID(),
      );
      const newId = Number(info.lastInsertRowid);
      for (const c of combo) {
        productRepository.rawRun(
          `INSERT INTO product_variant_values (product_id, attribute_id, attribute_value_id, uuid) VALUES (?, ?, ?, ?)`,
          newId, c.attribute_id, c.value_id, randomUUID(),
        );
      }
      created.push(newId);
    }
  });
  audit(req, 'gerar_variantes', 'product', parentId, null, { created: created.length, skipped: skipped.length });
  res.status(201).json({ created, skipped, total: combos.length });
});

function cartesian<T>(arrays: T[][]): T[][] {
  return arrays.reduce<T[][]>((acc, arr) => acc.flatMap((a) => arr.map((b) => [...a, b])), [[]]);
}

// ---------- Atributos de variante (CRUD) ----------
router.get('/attributes', requirePermission('commercial.products.view'), requireCapability('commercial.variantes'), (_req, res) => {
  res.json(productAttributeRepository.listAll());
});

router.post('/attributes', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const { name } = req.body ?? {};
  if (!name || !String(name).trim()) {
    res.status(400).json({ error: 'Campo obrigatório: name' });
    return;
  }
  const id = productAttributeRepository.create({ name: String(name).trim(), uuid: randomUUID() });
  const created = productAttributeRepository.findById(id);
  audit(req, 'criar', 'product_attribute', id, null, created);
  res.status(201).json(created);
});

router.put('/attributes/:id', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const id = Number(req.params.id);
  const before = productAttributeRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Atributo não encontrado.' });
    return;
  }
  const { name } = req.body ?? {};
  if (!name || !String(name).trim()) {
    res.status(400).json({ error: 'Campo obrigatório: name' });
    return;
  }
  productAttributeRepository.update(id, { name: String(name).trim() } as Record<string, unknown>);
  const after = productAttributeRepository.findById(id);
  audit(req, 'editar', 'product_attribute', id, before, after);
  res.json(after);
});

router.delete('/attributes/:id', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const id = Number(req.params.id);
  const before = productAttributeRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Atributo não encontrado.' });
    return;
  }
  productAttributeRepository.softDeleteWithValues(id);
  audit(req, 'excluir', 'product_attribute', id, before, null);
  res.json({ ok: true });
});

// ---------- Valores de atributo (CRUD) ----------
router.get('/attributes/:id/values', requirePermission('commercial.products.view'), requireCapability('commercial.variantes'), (req, res) => {
  res.json(productAttributeValueRepository.listByAttribute(Number(req.params.id)));
});

router.post('/attributes/:id/values', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const attributeId = Number(req.params.id);
  const attr = productAttributeRepository.findById(attributeId);
  if (!attr) {
    res.status(404).json({ error: 'Atributo não encontrado.' });
    return;
  }
  const { value, sortOrder } = req.body ?? {};
  if (!value || !String(value).trim()) {
    res.status(400).json({ error: 'Campo obrigatório: value' });
    return;
  }
  const id = productAttributeValueRepository.create({ attribute_id: attributeId, value: String(value).trim(), sort_order: sortOrder ?? 0, uuid: randomUUID() });
  const created = productAttributeValueRepository.findById(id);
  audit(req, 'criar', 'product_attribute_value', id, null, created);
  res.status(201).json(created);
});

router.put('/attributes/:attrId/values/:id', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const id = Number(req.params.id);
  const before = productAttributeValueRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Valor de atributo não encontrado.' });
    return;
  }
  /**
   * Só entra no UPDATE o que veio no corpo.
   *
   * Antes o patch era montado com os dois campos sempre, virando `null` o que o cliente
   * não mandou — e `BaseRepository.update` grava tudo que recebe, inclusive null
   * (repository.ts). Como a tela só manda `value`, todo rename escrevia
   * `sort_order = NULL` numa coluna NOT NULL: 500 em 100% das tentativas. O sintoma para o
   * lojista era "não dá para editar o valor, só apagar e criar de novo".
   */
  const { value, sortOrder } = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (value !== undefined) {
    if (!String(value).trim()) {
      res.status(400).json({ error: 'O valor não pode ficar em branco.' });
      return;
    }
    patch.value = String(value).trim();
  }
  if (sortOrder !== undefined && sortOrder !== null) patch.sort_order = Number(sortOrder);
  if (!Object.keys(patch).length) {
    res.status(400).json({ error: 'Informe ao menos value ou sortOrder.' });
    return;
  }
  productAttributeValueRepository.update(id, patch as Record<string, unknown>);
  const after = productAttributeValueRepository.findById(id);
  audit(req, 'editar', 'product_attribute_value', id, before, after);
  res.json(after);
});

router.delete('/attributes/:attrId/values/:id', requirePermission('commercial.products.variants.manage'), requireCapability('commercial.variantes'), (req, res) => {
  const id = Number(req.params.id);
  const before = productAttributeValueRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Valor de atributo não encontrado.' });
    return;
  }
  productAttributeValueRepository.softDelete(id);
  audit(req, 'excluir', 'product_attribute_value', id, before, null);
  res.json({ ok: true });
});

// ---------- Listas de preço ----------
router.get('/price-lists', requirePermission('commercial.pricelists.view'), (_req, res) => {
  res.json(priceListRepository.listAll());
});

router.get('/price-lists/:id', requirePermission('commercial.pricelists.view'), (req, res) => {
  const id = Number(req.params.id);
  const list = priceListRepository.findDetail(id);
  if (!list) {
    res.status(404).json({ error: 'Lista de preço não encontrada.' });
    return;
  }
  const items = priceListItemRepository.listByPriceList(id);
  res.json({ ...list, items });
});

router.post('/price-lists', requirePermission('commercial.pricelists.manage'), (req, res) => {
  const { name, isDefault } = req.body ?? {};
  if (!name || !String(name).trim()) {
    res.status(400).json({ error: 'Campo obrigatório: name' });
    return;
  }
  let newId = 0;
  priceListRepository.transaction(() => {
    if (isDefault) priceListRepository.unsetOtherDefaults();
    newId = priceListRepository.create({ name: String(name).trim(), is_default: isDefault ? 1 : 0, uuid: randomUUID() });
  });
  const created = priceListRepository.findById(newId);
  audit(req, 'criar', 'price_list', newId, null, created);
  res.status(201).json(created);
});

router.put('/price-lists/:id', requirePermission('commercial.pricelists.manage'), (req, res) => {
  const id = Number(req.params.id);
  const before = priceListRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Lista de preço não encontrada.' });
    return;
  }
  const { name, active, isDefault } = req.body ?? {};
  priceListRepository.transaction(() => {
    if (isDefault) priceListRepository.unsetOtherDefaults();
    priceListRepository.update(id, {
      name: name ?? null,
      active: active != null ? (active ? 1 : 0) : null,
      is_default: isDefault != null ? (isDefault ? 1 : 0) : null,
    } as Record<string, unknown>);
  });
  const after = priceListRepository.findById(id);
  audit(req, 'editar', 'price_list', id, before, after);
  res.json(after);
});

router.delete('/price-lists/:id', requirePermission('commercial.pricelists.manage'), (req, res) => {
  const id = Number(req.params.id);
  const before = priceListRepository.findById(id);
  if (!before) {
    res.status(404).json({ error: 'Lista de preço não encontrada.' });
    return;
  }
  priceListRepository.transaction(() => {
    priceListRepository.migrateCustomers(id);
    priceListRepository.softDelete(id);
  });
  audit(req, 'excluir', 'price_list', id, before, null);
  res.json({ ok: true });
});

router.post('/price-lists/bulk-delete', requirePermission('commercial.pricelists.manage'), (req, res) => {
  const bodyIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids: number[] = [...new Set(bodyIds.map((id) => Number(id)))];
  if (!ids.length) {
    res.status(400).json({ error: 'Informe ao menos um id.' });
    return;
  }
  const deletedIds: number[] = [];
  const skipped: number[] = [];
  priceListRepository.transaction(() => {
    for (const id of ids) {
      const before = priceListRepository.findById(id);
      if (!before) {
        skipped.push(id);
        continue;
      }
      priceListRepository.migrateCustomers(id);
      priceListRepository.softDelete(id);
      audit(req, 'excluir', 'price_list', id, before, null);
      deletedIds.push(id);
    }
  });
  res.json({ deleted: deletedIds.length, deletedIds, skipped });
});

router.put('/price-lists/:id/items', requirePermission('commercial.pricelists.manage'), (req, res) => {
  const id = Number(req.params.id);
  const list = priceListRepository.findById(id);
  if (!list) {
    res.status(404).json({ error: 'Lista de preço não encontrada.' });
    return;
  }
  const { items } = req.body ?? {};
  if (!Array.isArray(items)) {
    res.status(400).json({ error: 'Campo obrigatório: items[{productId, minQty, unitPriceCents}].' });
    return;
  }
  try {
    priceListRepository.transaction(() => {
      priceListItemRepository.deleteByPriceList(id);
      for (const item of items) {
        priceListItemRepository.create({ price_list_id: id, product_id: Number(item.productId), min_qty: Number(item.minQty ?? 1), unit_price_cents: Math.round(item.unitPriceCents) });
      }
      // Itens não têm updated_at próprio — tocar a lista pai (e zerar synced_at) é o
      // que faz o sync enxergar a mudança e replicar os filhos.
      priceListRepository.rawRun("UPDATE price_lists SET updated_at = datetime('now'), synced_at = NULL WHERE id = ?", id);
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    return;
  }
  const after = priceListItemRepository.listByPriceList(id);
  audit(req, 'editar', 'price_list_items', id, null, after);
  res.json({ items: after });
});

// ---------- Favoritar / desfavoritar produto ----------
router.post('/products/:id/favorite', requirePermission('commercial.products.edit'), (req, res) => {
  const id = Number(req.params.id);
  const product = productRepository.findById(id);
  if (!product) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const newState = req.body?.favorite === true || req.body?.favorite === 1 ? 1 : 0;
  productRepository.setFavorite(id, newState === 1);
  audit(req, newState ? 'favoritar' : 'desfavoritar', 'product', id, null, { favorite: newState });
  res.json({ id, favorite: newState });
});

router.post('/pricing/resolve', requirePermission('store.sales.create'), (req, res) => {
  const { customerId, items } = req.body ?? {};
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'Campo obrigatório: items[{productId, qty}].' });
    return;
  }
  const prices = resolveMany(
    items.map((i: { productId: number; qty: number }) => ({ productId: Number(i.productId), qty: Number(i.qty) })),
    customerId ?? null,
  ).map((p, idx) => ({ productId: Number(items[idx].productId), ...p }));
  res.json({ prices });
});

export default router;
