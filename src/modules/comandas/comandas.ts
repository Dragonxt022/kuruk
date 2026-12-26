import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { getService, hasService } from '../../core/services/registry';
import { audit } from '../../core/audit/service';
import type { CommercialPricingService } from '../commercial/setup';
import type { FoodserviceKitchenService } from '../foodservice/setup';
import type { KitchenItemSync } from '../foodservice/kitchen';
import { resetNoteModel } from './noteSuggestions';
import type { StoreSalesService } from '../store/setup';
import type { SaleInput, SalePaymentInput } from '../store/sales';
import { assertAuth } from '../../shared/auth';
import { attachComplements } from '../../shared/lineGroupComplements';
import { comandaRepository, comandaItemRepository } from './repositories/ComandaRepository';
import { storeTableRepository } from './repositories/StoreTableRepository';
import { saleRepository } from '../store/repositories/SaleRepository';
import { notifyTableEvents } from './tableEvents';

interface OpenComandaParams { tableId?: number; customerId?: number; notes?: string }
interface AddItemParams {
  productId: number; qty: number; notes?: string; lineGroupUuid?: string;
  /** Cliente no local, item embalado para viagem. Adicionais herdam do principal. */
  paraViagem?: boolean;
  /** 'garcom' (padrão) ou 'cliente_qr'. */
  origem?: 'garcom' | 'cliente_qr';
  qrOrderId?: number | null;
  /** Preço congelado vindo do pedido público (o cliente paga o que viu no celular). */
  unitPriceCents?: number | null;
}

interface ComandaRow {
  id: number; table_id: number | null; status: string; notes: string | null;
  customer_id: number | null; opened_by: number; sale_id?: number | null;
  closed_at?: string | null;
}

interface ComandaItemRow {
  id: number; productId: number; productName: string; qty: number; notes: string | null;
  lineGroupUuid: string | null; unit_price_cents: number;
  paraViagem?: number; qrOrderId?: number | null; origem?: string;
}

/**
 * Produto principal da mesma linha de complementos (`line_group_uuid`).
 *
 * O primeiro item lançado no grupo é o principal; os seguintes são complementos.
 * Quando o próprio item consultado é o primeiro (ou não há grupo), devolve `null`
 * e o preço segue o caminho normal. Usado tanto ao lançar quanto ao só alterar a
 * quantidade — sem isso, mudar a qtd de um adicional re-resolvia o preço de
 * catálogo e apagava o `price_override_cents` do grupo.
 */
function findLineBaseProductId(
  comandaId: number, lineGroupUuid: string | null, currentItemId?: number,
): number | null {
  if (!lineGroupUuid) return null;
  const base = comandaItemRepository.rawOne(
    // Inclui itens anulados de propósito: se o principal foi anulado mas os
    // adicionais continuam na mesa, o preço deles ainda é o do grupo.
    `SELECT id, product_id FROM comanda_items
      WHERE comanda_id = ? AND line_group_uuid = ? AND deleted_at IS NULL
      ORDER BY id LIMIT 1`,
    comandaId, lineGroupUuid,
  ) as { id: number; product_id: number } | undefined;
  if (!base || base.id === currentItemId) return null;
  return base.product_id;
}

/** Preço congelado da linha: complemento usa override/catálogo do grupo; o resto, pricing. */
function resolveLineUnitPrice(
  pricing: CommercialPricingService, comanda: ComandaRow, productId: number, qty: number,
  lineGroupUuid: string | null, currentItemId?: number,
): number {
  const baseProductId = findLineBaseProductId(comanda.id, lineGroupUuid, currentItemId);
  if (baseProductId != null && baseProductId !== productId) {
    const complementCents = pricing.resolveComplementPrice(baseProductId, productId);
    if (complementCents != null) return complementCents;
  }
  return pricing.resolvePrice(productId, qty, comanda.customer_id).unitCents;
}

function isFractional(productId: number): boolean {
  const p = comandaRepository.rawOne('SELECT unit FROM products WHERE id = ?', productId) as { unit: string | null } | undefined;
  return ['kg', 'g', 'L', 'ml'].includes(String(p?.unit ?? '').trim());
}

/** Peso e volume com 3 casas, a precisão da venda: sem isto a mesa e o caixa diferem em centavos. */
function normalizeQty(productId: number, qty: number): number {
  return isFractional(productId) ? Math.round(qty * 1000) / 1000 : qty;
}

export function openComanda(
  req: Request, params: OpenComandaParams,
): { ok: true; id: number; created: boolean } | { ok: false; error: string } {
  assertAuth(req);
  /**
   * `store_tables.status` é o espelho da comanda aberta, mas pode ficar defasado: a
   * sincronização aplica a mesa e a comanda como registros separados, e um fechamento
   * interrompido deixa o status para trás. Confiar só nele recusava uma mesa livre com
   * "Mesa ja esta ocupada" (era o erro que o cliente via no pedido pelo QR).
   *
   * Aqui a comanda aberta manda:
   *  - existe comanda aberta → devolve a mesma (abrir de novo não duplica a conta);
   *  - status "ocupada" sem comanda → a mesa de fato está livre; o estado órfão é
   *    corrigido na transação abaixo.
   */
  let tableStatus: string | null = null;
  if (params.tableId) {
    const table = storeTableRepository.rawOne(
      "SELECT id, status FROM store_tables WHERE id = ? AND deleted_at IS NULL",
      params.tableId,
    ) as { id: number; status: string } | undefined;
    if (!table) return { ok: false, error: 'Mesa nao encontrada.' };
    tableStatus = table.status;
    const open = comandaRepository.findOpenByTable(params.tableId) as { id: number } | undefined;
    if (open) {
      // Grade dessincronizada ("livre" com conta aberta): corrige o espelho para que a
      // tela e as próximas aberturas enxerguem a mesa ocupada.
      if (table.status === 'livre') storeTableRepository.occupy(params.tableId);
      return { ok: true, id: Number(open.id), created: false };
    }
  }
  // Garante atomicidade: a criação da comanda e a ocupação da mesa ocorrem juntas
  // ou nenhuma das duas é persistida. O `free` só aparece quando o espelho está órfão.
  let id: number;
  try {
    comandaRepository.transaction(() => {
      if (params.tableId && tableStatus !== null && tableStatus !== 'livre') {
        storeTableRepository.free(params.tableId);
      }
      id = comandaRepository.create({
        table_id: params.tableId ?? null,
        customer_id: params.customerId ?? null,
        opened_by: req.user.id,
        // UTC no formato do SQLite (datetime('now')): a grade de Mesas calcula "aberta há…" daqui.
        opened_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        notes: params.notes ?? null,
        uuid: randomUUID(),
        origin_machine: req.headers['x-machine'] ?? null,
      });
      if (params.tableId) {
        storeTableRepository.occupy(params.tableId);
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Erro ao abrir comanda.' };
  }
  audit(req, 'abrir_comanda', 'comanda', id!, null, { tableId: params.tableId, customerId: params.customerId });
  return { ok: true, id: id!, created: true };
}

export function addItem(req: Request, comandaId: number, params: AddItemParams): { ok: true; id: number } | { ok: false; error: string } {
  assertAuth(req);
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  const product = comandaRepository.rawOne(
    `SELECT id, name, price_cents, active, product_type, parent_product_id
       FROM products WHERE id = ? AND deleted_at IS NULL`,
    params.productId,
  ) as {
    id: number; name: string; price_cents: number; active: number;
    product_type: string; parent_product_id: number | null;
  } | undefined;
  if (!product) return { ok: false, error: 'Produto nao encontrado.' };
  // Recusar aqui, e não só no caixa: um item invendável na mesa travava a conta inteira.
  if (!product.active) return { ok: false, error: `"${product.name}" está desativado e não pode ser lançado.` };
  if (product.product_type === 'variante' && product.parent_product_id === null) {
    return { ok: false, error: `"${product.name}" tem variações — escolha a variação (tamanho, cor etc.).` };
  }
  const qty = normalizeQty(product.id, params.qty);
  if (!(qty > 0)) return { ok: false, error: 'Quantidade deve ser positiva.' };
  const pricing = getService<CommercialPricingService>('commercial.pricing');
  const unitPriceCents = params.unitPriceCents != null && Number.isFinite(Number(params.unitPriceCents))
    ? Math.max(0, Math.round(Number(params.unitPriceCents)))
    : resolveLineUnitPrice(
        pricing, comanda, product.id, qty, params.lineGroupUuid ?? null,
      );
  if (!comandaItemRepository.listActiveByComanda(comandaId).length) comandaRepository.restartClock(comandaId);
  const itemId = comandaItemRepository.create({
    comanda_id: comandaId,
    product_id: product.id,
    product_name: product.name,
    qty,
    unit_price_cents: unitPriceCents,
    notes: params.notes ?? null,
    line_group_uuid: params.lineGroupUuid ?? null,
    para_viagem: params.paraViagem ? 1 : 0,
    origem: params.origem ?? 'garcom',
    qr_order_id: params.qrOrderId ?? null,
    added_by: req.user.id,
    uuid: randomUUID(),
    origin_machine: req.headers['x-machine'] ?? null,
  });
  audit(req, 'adicionar_item_comanda', 'comanda_item', itemId, null, { comandaId, productId: product.id, qty, unitPriceCents });
  // NÃO avisa a cozinha aqui: enquanto o garçom está montando o pedido o cliente pode
  // desistir ou trocar. A cozinha só recebe quando ele aperta "Enviar p/ cozinha"
  // (sendToKitchen abaixo). Venda direta no PDV continua avisando na hora — ali o
  // pedido já está pago e confirmado.
  // Pediram mais uma coisa depois de chamar a conta: o caixa não pode fechar com o
  // total antigo, então o aviso cai e o garçom manda de novo quando for a hora.
  comandaRepository.setReadyForPayment(comandaId, false);
  return { ok: true, id: itemId };
}

/**
 * "Enviar p/ cozinha": ação EXPLÍCITA do garçom. Envia apenas os itens ainda não
 * enviados (pode apertar quantas vezes quiser sem duplicar — o vínculo em
 * kitchen_ticket_items.comanda_item_id marca o que já foi) e devolve quantos itens
 * geraram produção. Produtos fora do roteamento (refrigerante de geladeira) contam
 * como enviados mas não aparecem no KDS.
 */
export function sendToKitchen(
  req: Request,
  comandaId: number,
  serviceType: 'local' | 'viagem' | 'entrega' = 'local',
  itemIds?: number[],
): {
  ok: true;
  sent: number;
  estimatedMinutes: number | null;
  /** Itens que ficaram de fora porque o produto não está no roteamento da cozinha. */
  unrouted: { name: string; qty: number }[];
} | { ok: false; error: string } {
  assertAuth(req);
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  let items = comandaItemRepository.listActiveByComanda(comandaId) as unknown as ComandaItemRow[];
  if (itemIds?.length) {
    const allowed = new Set(itemIds.map((id) => Number(id)));
    items = items.filter((i) => allowed.has(Number(i.id)));
  }
  if (!items.length) return { ok: false, error: 'Comanda sem itens.' };

  // Pedido do cliente que o garçom ainda NÃO confirmou não pode vazar para a cozinha
  // pelo botão normal de "Enviar p/ cozinha". A confirmação marca a rodada antes de
  // chamar esta função, então os itens dela passam.
  const pendingQrOrders = new Set(
    (comandaItemRepository.raw(
      "SELECT id FROM qr_orders WHERE comanda_id = ? AND status = 'pendente' AND deleted_at IS NULL",
      comandaId,
    ) as { id: number }[]).map((r) => Number(r.id)),
  );
  items = items.filter((i) => i.qrOrderId == null || !pendingQrOrders.has(Number(i.qrOrderId)));
  if (!items.length) return { ok: true, sent: 0, estimatedMinutes: null, unrouted: [] };

  if (!hasService('foodservice.kitchen')) return { ok: true, sent: 0, estimatedMinutes: null, unrouted: [] };
  const kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen');
  const alreadySent = new Set(kitchen.findSentComandaItemIds(items.map((i) => i.id)));
  // O principal leva os complementos do grupo no ticket — Granola/Leite não são produtos
  // roteados e, sem isso, a cozinha só via o Açaí.
  const enriched = attachComplements(items, (i) => i.productName ?? String(i.productId));
  const pending = enriched.filter((i) => !alreadySent.has(i.id));
  if (!pending.length) return { ok: true, sent: 0, estimatedMinutes: null, unrouted: [] };

  // "Viagem" por item. Se o chamador marcou o pedido inteiro como viagem (tela antiga
  // ou confirmação do QR), o fallback vale para itens sem flag gravada.
  const explicitTakeaway = serviceType !== 'local';
  const hasFlag = pending.some((i) => Number(i.paraViagem) === 1);
  const takeawayByItem = pending.map((i) => Number(i.paraViagem) === 1 || (explicitTakeaway && !hasFlag));
  const allTakeaway = takeawayByItem.every(Boolean);

  const tableLabel = comanda.table_id
    ? (storeTableRepository.findByComandaTableId(comanda.table_id) as { label: string } | undefined)?.label
    : undefined;
  let result: { items: number; maxEstimatedMinutes: number | null; unrouted: { name: string; qty: number }[] };
  try {
    result = kitchen.notifyOrder(req, {
      sourceType: 'comanda', sourceId: comandaId, expandKits: true,
      tableLabel,
      serviceType: allTakeaway ? 'viagem' : 'local',
      items: pending.map((i, idx) => ({
        productId: i.productId,
        name: i.productName ?? String(i.productId),
        qty: i.qty,
        notes: i.notes ?? undefined,
        complements: i.complements,
        comandaItemId: i.id,
        paraViagem: takeawayByItem[idx],
      })),
    });
  } catch {
    // Aqui falha NÃO é silenciosa: o garçom precisa saber que a cozinha não recebeu.
    return { ok: false, error: 'Nao foi possivel enviar para a cozinha. Tente de novo.' };
  }
  audit(req, 'enviar_cozinha', 'comanda', comandaId, null, {
    itensEnviados: result.items, itensNoPedido: pending.length, minutosEstimados: result.maxEstimatedMinutes,
    semRoteamento: result.unrouted.map((i) => i.name),
  });
  return { ok: true, sent: result.items, estimatedMinutes: result.maxEstimatedMinutes, unrouted: result.unrouted };
}

/**
 * Espelha na cozinha a quantidade do item e os complementos do pedido dele. O ticket guarda
 * um retrato do envio: sem isto, trocar 3 por 2 (ou tirar a granola) depois de enviar
 * deixava a cozinha preparando o pedido antigo.
 */
function mirrorLineToKitchen(req: Request, comandaId: number, itemId: number, lineGroupUuid: string | null): KitchenItemSync {
  if (!hasService('foodservice.kitchen')) return 'nao_enviado';
  const kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen');
  const items = comandaItemRepository.listActiveByComanda(comandaId) as unknown as ComandaItemRow[];
  const own = items.find((i) => i.id === itemId);
  const results = own ? [kitchen.syncTicketItem(req, itemId, { qty: own.qty })] : [];
  const baseId = lineGroupUuid ? comandaItemRepository.lineGroupBaseId(comandaId, lineGroupUuid) : null;
  if (baseId != null && baseId !== itemId) {
    const base = attachComplements(items, (i) => i.productName ?? String(i.productId)).find((i) => i.id === baseId);
    if (base) {
      results.push(kitchen.syncTicketItem(req, baseId, { complements: base.complements?.join(', ') ?? null }));
    }
  }
  // O aviso que importa é o pior: alguma parte já está sendo feita do jeito antigo.
  return results.find((r) => r === 'ja_em_producao') ?? results.find((r) => r === 'atualizado') ?? 'nao_enviado';
}

/**
 * Os adicionais acompanham o principal: 2 X-Burger levam 2 Bacon. Vale para principal vendido por
 * unidade; numa pesagem o adicional é o daquela porção. Devolve as novas quantidades.
 */
function adicionaisQueAcompanham(
  comandaId: number, item: { id: number; product_id: number; line_group_uuid: string | null }, novaQty: number,
): { id: number; qty: number }[] {
  if (!item.line_group_uuid) return [];
  if (comandaItemRepository.lineGroupBaseId(comandaId, item.line_group_uuid) !== item.id) return [];
  const linhas = comandaItemRepository.listActiveByComanda(comandaId) as unknown as ComandaItemRow[];
  const principal = linhas.find((l) => l.id === item.id);
  if (!principal || isFractional(item.product_id) || !(principal.qty > 0)) return [];
  return linhas
    .filter((l) => l.lineGroupUuid === item.line_group_uuid && l.id !== item.id)
    .map((l) => {
      const q = (l.qty * novaQty) / principal.qty;
      return { id: l.id, qty: Number.isInteger(l.qty) ? Math.max(1, Math.round(q)) : Math.round(q * 1000) / 1000 };
    });
}

/** Muda a quantidade de um item lançado e devolve se a cozinha ficou sabendo. */
export function updateItemQty(req: Request, comandaId: number, itemId: number, qty: number): { ok: true; kitchen: KitchenItemSync } | { ok: false; error: string } {
  assertAuth(req);
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  const item = comandaItemRepository.findInComanda(itemId, comandaId) as
    { id: number; voided_at: string | null; product_id: number; line_group_uuid: string | null } | undefined;
  if (!item) return { ok: false, error: 'Item nao encontrado.' };
  if (item.voided_at) return { ok: false, error: 'Item ja foi anulado.' };
  qty = normalizeQty(item.product_id, qty);
  if (!(qty > 0)) return { ok: false, error: 'Quantidade deve ser positiva.' };
  const pricing = getService<CommercialPricingService>('commercial.pricing');
  const unitPriceCents = resolveLineUnitPrice(
    pricing, comanda, item.product_id, qty, item.line_group_uuid, item.id,
  );
  // Lidos antes de gravar: a proporção é sobre a quantidade antiga do principal.
  const adicionais = adicionaisQueAcompanham(comandaId, item, qty);
  comandaItemRepository.update(itemId, { qty, unit_price_cents: unitPriceCents });
  for (const a of adicionais) comandaItemRepository.update(a.id, { qty: a.qty });
  audit(req, 'editar_qtd_item_comanda', 'comanda_item', itemId, null, { qty, unitPriceCents });
  comandaRepository.setReadyForPayment(comandaId, false);
  let kitchen: KitchenItemSync = 'nao_enviado';
  try {
    kitchen = mirrorLineToKitchen(req, comandaId, itemId, item.line_group_uuid);
    for (const a of adicionais) {
      const r = mirrorLineToKitchen(req, comandaId, a.id, item.line_group_uuid);
      if (kitchen !== 'ja_em_producao' && r !== 'nao_enviado') kitchen = r;
    }
  } catch { /* best-effort: a conta já está certa */ }
  return { ok: true, kitchen };
}

/**
 * Observação por item DEPOIS de lançado: na tela o garçom clica no nome do item e
 * escreve/ajusta a observação num modal. Vazio remove. Enquanto o item ainda não foi
 * pra produção, a mudança espelha no ticket da cozinha (syncItemNotes).
 */
export function updateItemNotes(req: Request, comandaId: number, itemId: number, notes: string | null): { ok: true; kitchen: KitchenItemSync } | { ok: false; error: string } {
  assertAuth(req);
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  const item = comandaItemRepository.findInComanda(itemId, comandaId) as { id: number; voided_at: string | null } | undefined;
  if (!item) return { ok: false, error: 'Item nao encontrado.' };
  if (item.voided_at) return { ok: false, error: 'Item ja foi anulado.' };
  const clean = notes && notes.trim() ? notes.trim() : null;
  comandaItemRepository.update(itemId, { notes: clean });
  audit(req, 'editar_obs_item_comanda', 'comanda_item', itemId, null, { notes: clean });
  resetNoteModel();
  let kitchen: KitchenItemSync = 'nao_enviado';
  try {
    if (hasService('foodservice.kitchen')) {
      kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen').syncItemNotes(req, itemId, clean);
    }
  } catch { /* best-effort: a observação já ficou salva na comanda */ }
  return { ok: true, kitchen };
}

/**
 * "Enviar para o caixa": o garçom não fecha a conta (o cargo dele não tem
 * `store.sales.create` — ver core/roles/presets.ts), então sinaliza que a mesa quer
 * pagar e o caixa vê o aviso na tela de Mesas.
 *
 * A comanda continua ABERTA: se o cliente pedir mais uma cerveja depois de chamar a
 * conta, o garçom lança normalmente — o que também desmarca o aviso, senão o caixa
 * fecharia uma conta com item faltando.
 */
export function setReadyForPayment(
  req: Request,
  comandaId: number,
  pronta: boolean,
): { ok: true } | { ok: false; error: string } {
  assertAuth(req);
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  comandaRepository.setReadyForPayment(comandaId, pronta);
  audit(req, pronta ? 'comanda_pronta_pagamento' : 'comanda_reaberta_pagamento', 'comanda', comandaId);
  return { ok: true };
}

export function voidItem(
  req: Request,
  comandaId: number,
  itemId: number,
  opts: { skipKitchen?: boolean } = {},
): { ok: true; voided: number } | { ok: false; error: string } {
  // Conta fechada já virou venda: anular o item aqui só descasaria o histórico da mesa do
  // que foi cobrado. Depois de paga, o caminho é cancelar ou devolver a venda.
  if (!comandaRepository.findOpen(comandaId)) return { ok: false, error: 'Comanda nao esta aberta.' };
  const item = comandaItemRepository.findInComanda(itemId, comandaId) as
    { id: number; voided_at: string | null; line_group_uuid: string | null } | undefined;
  if (!item) return { ok: false, error: 'Item nao encontrado.' };
  if (item.voided_at) return { ok: false, error: 'Item ja foi anulado.' };

  // Principal + complementos são um pedido só. Anular o principal leva os adicionais
  // junto (senão Granola/Leite ficavam soltos na mesa); anular um complemento remove
  // só aquela linha. O "principal" é o primeiro item do grupo, inclusive anulados —
  // a mesma régua usada pelo preço e pelo fechamento.
  let ids = [itemId];
  if (item.line_group_uuid) {
    const group = comandaItemRepository.activeLineGroupIds(comandaId, item.line_group_uuid);
    const baseId = comandaItemRepository.lineGroupBaseId(comandaId, item.line_group_uuid);
    // Sem principal ativo (dado antigo, de antes da correção), qualquer complemento
    // que sobrou é órfão: remover um já limpa o grupo inteiro.
    const baseActive = baseId !== null && group.includes(baseId);
    if (baseId === itemId || !baseActive) {
      if (group.length) ids = group;
    }
  }

  comandaItemRepository.voidMany(ids);
  // A conta mudou: o caixa não pode fechar com o aviso "quer pagar" do total antigo.
  comandaRepository.setReadyForPayment(comandaId, false);
  audit(req, 'anular_item_comanda', 'comanda_item', itemId, null, { itemIds: ids });
  // Best-effort: remove os itens do ticket da cozinha se ainda não foram pra produção
  // (ticket sem nenhum item ativo é cancelado junto). Falha aqui não desfaz a anulação.
  if (!opts.skipKitchen) {
    try {
      if (hasService('foodservice.kitchen')) {
        const kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen');
        for (const id of ids) kitchen.voidComandaItem(req, id);
        // Saiu só um complemento: o pedido principal continua na cozinha, sem ele.
        if (item.line_group_uuid) mirrorLineToKitchen(req, comandaId, itemId, item.line_group_uuid);
      }
    } catch { /* best-effort */ }
  }
  return { ok: true, voided: ids.length };
}

/**
 * A cozinha cancelou um pedido: anula os itens da comanda que geraram o ticket junto
 * com os complementos do mesmo grupo. Quem chama (`foodservice.kitchen.cancelTicket`)
 * já está cancelando o ticket, então não acionamos `voidComandaItem` de novo.
 */
export function voidItemsForKitchen(req: Request, comandaItemIds: number[]): { ok: true; voided: number } {
  const ids = [...new Set(comandaItemIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  let voided = 0;
  comandaRepository.transaction(() => {
    for (const itemId of ids) {
      const item = comandaItemRepository.rawOne(
        'SELECT comanda_id, voided_at FROM comanda_items WHERE id = ? AND deleted_at IS NULL',
        itemId,
      ) as { comanda_id: number; voided_at: string | null } | undefined;
      if (!item || item.voided_at) continue;
      const result = voidItem(req, Number(item.comanda_id), itemId, { skipKitchen: true });
      if (result.ok) voided += result.voided;
    }
  });
  if (voided > 0) notifyTableEvents();
  return { ok: true, voided };
}

export function transfer(req: Request, comandaId: number, targetTableId: number): { ok: true } | { ok: false; error: string } {
  const comanda = comandaRepository.rawOne(
    "SELECT id, table_id, status FROM comandas WHERE id = ? AND deleted_at IS NULL",
    comandaId,
  ) as { id: number; table_id: number | null; status: string } | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  try {
    comandaRepository.transaction(() => {
      const target = storeTableRepository.rawOne(
        "SELECT id, status FROM store_tables WHERE id = ? AND deleted_at IS NULL",
        targetTableId,
      ) as { id: number; status: string } | undefined;
      if (!target) throw new Error('Mesa destino nao encontrada.');
      if (target.status !== 'livre') {
        // Conta vazia não segura a mesa: é descartada para a outra entrar.
        const vazia = comandaRepository.findEmptyByTable(targetTableId);
        if (!vazia || vazia === comandaId) throw new Error('Mesa destino esta ocupada.');
        comandaRepository.cancel(vazia);
      }
      if (comanda.table_id) storeTableRepository.free(comanda.table_id);
      storeTableRepository.occupy(targetTableId);
      comandaRepository.transferTable(comandaId, targetTableId);
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Erro ao transferir.' };
  }
  audit(req, 'transferir_comanda', 'comanda', comandaId, { tableIdAntes: comanda.table_id }, { tableIdDepois: targetTableId });
  // A cozinha guarda o rótulo da mesa no ticket: sem atualizar, o pedido continuava
  // aparecendo na mesa antiga. Best-effort — a transferência já aconteceu.
  const novaMesa = (storeTableRepository.findByComandaTableId(targetTableId) as { label: string } | undefined)?.label;
  relabelKitchenTickets(req, comandaId, comandaId, novaMesa);
  return { ok: true };
}

/** Faz os tickets abertos da cozinha seguirem a comanda (mesa nova ou comanda unida). */
function relabelKitchenTickets(req: Request, fromComandaId: number, toComandaId: number, tableLabel?: string): void {
  try {
    if (!hasService('foodservice.kitchen')) return;
    getService<FoodserviceKitchenService>('foodservice.kitchen').followComandaTickets(req, {
      fromComandaId, toComandaId, tableLabel: tableLabel ?? null,
    });
  } catch { /* cozinha indisponível: a operação da comanda continua */ }
}

export function split(req: Request, comandaId: number, itemIds: number[]): { ok: true; newComandaId: number } | { ok: false; error: string } {
  assertAuth(req);
  if (!itemIds?.length) return { ok: false, error: 'Nenhum item informado para dividir.' };
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda || comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao encontrada ou nao esta aberta.' };
  const validCount = comandaItemRepository.validateBelongToComanda(itemIds, comandaId);
  if (validCount !== itemIds.length) return { ok: false, error: 'Um ou mais itens nao encontrados ou ja anulados.' };
  // Principal e complementos são um pedido só: dividir meio grupo deixaria o
  // adicional como "principal" na comanda nova (ver attachComplements no fechamento).
  if (comandaItemRepository.hasIncompleteLineGroup(itemIds, comandaId)) {
    return { ok: false, error: 'Selecione o item principal e todos os complementos do mesmo grupo.' };
  }
  // A rodada do QR pertence a UMA comanda: separar parte dela antes da confirmação
  // deixaria itens sem ninguém para confirmar.
  if (comandaItemRepository.hasPendingQrItem(itemIds)) {
    return { ok: false, error: 'Confirme ou recuse o pedido do QR Code antes de dividir estes itens.' };
  }
  let newComandaId: number;
  comandaRepository.transaction(() => {
    newComandaId = comandaRepository.create({
      table_id: null,
      customer_id: comanda.customer_id,
      opened_by: req.user.id,
      // A conta dividida continua sendo a mesma mesa/atendimento: herda a hora de abertura.
      opened_at: (comanda as { opened_at?: string | null }).opened_at ?? new Date().toISOString().slice(0, 19).replace('T', ' '),
      notes: comanda.notes,
      uuid: randomUUID(),
      origin_machine: req.headers['x-machine'] ?? null,
    });
    comandaItemRepository.moveToComanda(itemIds, newComandaId);
    // O total da origem mudou: o aviso "quer pagar" não vale mais.
    comandaRepository.setReadyForPayment(comandaId, false);
    // Os tickets da cozinha seguem os itens; senão cancelar a origem cancelaria
    // produção que já pertence à comanda nova. Best-effort: a divisão não pode
    // falhar por causa da cozinha (mesmo padrão de voidItem/cancelComanda).
    try {
      if (hasService('foodservice.kitchen')) {
        getService<FoodserviceKitchenService>('foodservice.kitchen').moveComandaItemTickets(req, {
          itemIds,
          toComandaId: newComandaId,
        });
      }
    } catch { /* cozinha indisponível: a divisão continua */ }
    audit(req, 'abrir_comanda', 'comanda', newComandaId, null, { origem: comandaId, tipo: 'divisao' });
    audit(req, 'dividir_comanda', 'comanda', comandaId, null, { origem: comandaId, destino: newComandaId, itens: itemIds });
    // Levou todos os itens? A origem vazia não pode continuar "aberta" segurando a
    // mesa (o garçom voltaria para uma mesa ocupada sem nenhum item).
    if (!comandaItemRepository.listActiveByComanda(comandaId).length) {
      comandaRepository.cancel(comandaId);
      if (comanda.table_id) storeTableRepository.free(comanda.table_id);
    }
  });
  return { ok: true, newComandaId: newComandaId! };
}

export function merge(req: Request, targetComandaId: number, sourceComandaId: number): { ok: true } | { ok: false; error: string } {
  if (targetComandaId === sourceComandaId) return { ok: false, error: 'Nao e possivel unir uma comanda com ela mesma.' };
  const target = comandaRepository.findOpen(targetComandaId) as ComandaRow | undefined;
  if (!target || target.status !== 'aberta') return { ok: false, error: 'Comanda destino nao encontrada ou nao esta aberta.' };
  const source = comandaRepository.findOpen(sourceComandaId) as ComandaRow | undefined;
  if (!source || source.status !== 'aberta') return { ok: false, error: 'Comanda origem nao encontrada ou nao esta aberta.' };
  comandaRepository.transaction(() => {
    comandaItemRepository.mergeIntoComanda(sourceComandaId, targetComandaId);
    // O pedido do QR que espera confirmação vai junto com os itens dele. Sem isto ele sumia
    // da lista do garçom e os itens iam para a conta (e para a cozinha) sem confirmação.
    comandaRepository.moveQrOrders(sourceComandaId, targetComandaId);
    // O total do destino mudou: o aviso "quer pagar" não vale mais.
    comandaRepository.setReadyForPayment(targetComandaId, false);
    comandaRepository.cancel(sourceComandaId);
    if (source.table_id) storeTableRepository.free(source.table_id);
    audit(req, 'unir_comandas', 'comanda', sourceComandaId, null, { origem: sourceComandaId, destino: targetComandaId });
    // Os pedidos já enviados passam a ser da comanda destino, com a mesa dela.
    const mesaDestino = target.table_id
      ? (storeTableRepository.findByComandaTableId(target.table_id) as { label: string } | undefined)?.label
      : undefined;
    relabelKitchenTickets(req, sourceComandaId, targetComandaId, mesaDestino);
  });
  return { ok: true };
}

export function closeComanda(
  req: Request, comandaId: number,
  input: {
    payments: SalePaymentInput[]; discountCents?: number; surchargeCents?: number; discountReason?: string;
    customerId?: number; customerName?: string; clientRequestId?: string;
  },
): { ok: true; saleId: number } | { ok: false; error: string } {
  if (input.clientRequestId) {
    const existing = saleRepository.findByClientRequestId(input.clientRequestId);
    if (existing) return { ok: true, saleId: existing.id as number };
  }
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  if (comandaRepository.countPendingQrOrders(comandaId) > 0) {
    return { ok: false, error: 'Há pedido do QR Code aguardando confirmação nesta mesa. Confirme ou recuse antes de fechar a conta.' };
  }
  const dbItems = comandaItemRepository.listActiveByComanda(comandaId) as unknown as ComandaItemRow[];
  const pricing = getService<CommercialPricingService>('commercial.pricing');
  // O primeiro item de cada line_group_uuid é o produto principal; os demais são
  // complementos. A busca inclui anulados: se o principal foi anulado mas o adicional
  // ficou, o preço do adicional continua sendo o do grupo (override ?? catálogo).
  const lineBase = new Map<string, number>();
  for (const row of comandaItemRepository.raw(
    `SELECT product_id AS productId, line_group_uuid AS lineGroupUuid
       FROM comanda_items WHERE comanda_id = ? AND deleted_at IS NULL ORDER BY id`,
    comandaId,
  ) as { productId: number; lineGroupUuid: string | null }[]) {
    if (row.lineGroupUuid && !lineBase.has(row.lineGroupUuid)) {
      lineBase.set(row.lineGroupUuid, row.productId);
    }
  }
  // Os itens e os preços saem SEMPRE da comanda. Aceitar a lista do cliente permitia fechar
  // uma conta com qualquer preço por chamada direta na API.
  const items = dbItems.map((i) => {
    let unitPriceCents = i.unit_price_cents;
    // Pedido do QR congela o preço que o cliente viu no celular; re-resolver aqui
    // poderia cobrar diferente do cardápio exibido.
    if (i.lineGroupUuid && i.origem !== 'cliente_qr') {
      const baseProductId = lineBase.get(i.lineGroupUuid);
      if (baseProductId != null && baseProductId !== i.productId) {
        const complementCents = pricing.resolveComplementPrice(baseProductId, i.productId);
        if (complementCents != null) unitPriceCents = complementCents;
      }
    }
    return {
      productId: i.productId,
      qty: i.qty,
      notes: i.notes ?? undefined,
      lineGroupUuid: i.lineGroupUuid ?? undefined,
      unitPriceCents,
      paraViagem: Number(i.paraViagem) === 1,
    };
  });
  if (!items.length) return { ok: false, error: 'Comanda sem itens para fechar.' };
  const saleInput: SaleInput = {
    items,
    payments: input.payments,
    discountCents: input.discountCents,
    surchargeCents: input.surchargeCents,
    discountReason: input.discountReason,
    customerId: input.customerId ?? comanda.customer_id ?? undefined,
    customerName: input.customerName,
    clientRequestId: input.clientRequestId,
  };
  const storeSales = getService<StoreSalesService>('store.sales');

  // Garante atomicidade: a venda, o fechamento da comanda e a liberação da mesa
  // são uma operação única. Se qualquer etapa falhar, o estado permanece intacto.
  let saleId: number;
  try {
    comandaRepository.transaction(() => {
      const saleResult = storeSales.createSale(req, saleInput, {
        allowPriceOverride: true,
        // Produto desativado ou excluído DEPOIS de servido continua sendo cobrado.
        allowInactiveProducts: true,
        // Itens já foram pra cozinha um a um via addItem (tickets 'comanda'); um ticket
        // 'sale' aqui seria duplicação de toda a comanda no KDS.
        skipKitchenNotify: true,
      });
      if (!saleResult.ok) throw new Error(saleResult.error);
      saleId = saleResult.id;
      comandaRepository.close(comandaId, saleResult.id);
      if (comanda.table_id) storeTableRepository.free(comanda.table_id);
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Erro ao fechar comanda.' };
  }
  audit(req, 'fechar_comanda', 'comanda', comandaId, null, { saleId: saleId! });
  return { ok: true, saleId: saleId! };
}

export function cancelComanda(req: Request, comandaId: number): { ok: true } | { ok: false; error: string } {
  const comanda = comandaRepository.findOpen(comandaId) as ComandaRow | undefined;
  if (!comanda) return { ok: false, error: 'Comanda nao encontrada.' };
  if (comanda.status !== 'aberta') return { ok: false, error: 'Comanda nao esta aberta.' };
  comandaRepository.transaction(() => {
    comandaRepository.cancel(comandaId);
    if (comanda.table_id) storeTableRepository.free(comanda.table_id);
  });
  audit(req, 'cancelar_comanda', 'comanda', comandaId);
  // Best-effort: tickets em aberto desta comanda viram 'cancelado' no KDS — sem isso a
  // cozinha produzia pedido de comanda que deixou de existir.
  try {
    if (hasService('foodservice.kitchen')) {
      getService<FoodserviceKitchenService>('foodservice.kitchen').cancelTicketsForSource(req, 'comanda', comandaId);
    }
  } catch { /* best-effort */ }
  return { ok: true };
}
