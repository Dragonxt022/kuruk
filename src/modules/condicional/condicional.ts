/**
 * Venda condicional ("sacola"): o cliente leva peças para provar em casa.
 *
 *  - Na SAÍDA o estoque baixa (a peça não está na prateleira) e o preço é congelado.
 *  - No ACERTO, na mesma transação, tudo volta ao estoque e só o que ficou vira uma venda
 *    normal (`createSale`). Assim caixa, recebíveis, relatórios e cupom são os de sempre.
 *  - Se não ficou com nada, é só a devolução.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { getService } from '../../core/services/registry';
import { audit } from '../../core/audit/service';
import { sumCents } from '../../shared/money';
import { assertAuth } from '../../shared/auth';
import { scheduleSyncSoon } from '../../core/sync/scheduler';
import { moveStockRaw, restoreLotsForSale } from '../commercial/stock';
import type { CommercialPricingService } from '../commercial/setup';
import { createSale, type SaleInput, type SaleItemInput } from '../store/sales';
import { condicionalRepository } from './repository';

export interface CondicionalInput {
  customerId: number;
  dueDate: string;
  notes?: string;
  items: { productId: number; qty: number }[];
}

export type SettleInput = Omit<SaleInput, 'items'> & { items: SaleItemInput[] };

export interface CondicionalRow {
  id: number;
  status: string;
  customer_id: number;
  customer_name: string;
  due_date: string;
  notes: string | null;
  total_cents: number;
  sale_id: number | null;
  created_at: string;
  closed_at: string | null;
}

export interface CondicionalItemRow {
  product_id: number;
  product_name: string;
  qty: number;
  unit_price_cents: number;
  total_cents: number;
  kept_qty: number;
  barcode: string | null;
  sku: string | null;
  unit: string | null;
  image_url: string | null;
}

export function listCondicionais(status?: string): unknown[] {
  return condicionalRepository.raw(
    `SELECT c.*, cu.phone AS customer_phone,
            (SELECT SUM(qty) FROM condicional_items i WHERE i.condicional_id = c.id) AS pieces
       FROM condicionais c
       LEFT JOIN customers cu ON cu.id = c.customer_id
      WHERE c.deleted_at IS NULL AND (? = '' OR c.status = ?)
      ORDER BY CASE WHEN c.status = 'aberto' THEN 0 ELSE 1 END,
               CASE WHEN c.status = 'aberto' THEN c.due_date END, c.id DESC
      LIMIT 500`,
    status ?? '', status ?? '',
  );
}

export function getCondicional(id: number): (CondicionalRow & { items: CondicionalItemRow[]; customer_phone: string | null }) | null {
  const row = condicionalRepository.rawOne(
    `SELECT c.*, cu.phone AS customer_phone FROM condicionais c
       LEFT JOIN customers cu ON cu.id = c.customer_id
      WHERE c.id = ? AND c.deleted_at IS NULL`,
    id,
  ) as (CondicionalRow & { customer_phone: string | null }) | undefined;
  if (!row) return null;
  const items = condicionalRepository.raw(
    `SELECT i.product_id, i.product_name, i.qty, i.unit_price_cents, i.total_cents, i.kept_qty,
            p.barcode, p.sku, p.unit, p.image_url
       FROM condicional_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.condicional_id = ? ORDER BY i.id`,
    id,
  ) as unknown as CondicionalItemRow[];
  return { ...row, items };
}

export function createCondicional(
  req: Request,
  input: CondicionalInput,
): { ok: true; id: number; totalCents: number } | { ok: false; error: string } {
  assertAuth(req);
  const customer = condicionalRepository.rawOne(
    'SELECT id, name FROM customers WHERE id = ? AND deleted_at IS NULL',
    input.customerId,
  ) as { id: number; name: string } | undefined;
  if (!customer) return { ok: false, error: 'Escolha um cliente cadastrado: é quem vai responder pelas peças.' };

  const pricing = getService<CommercialPricingService>('commercial.pricing');
  const items: { productId: number; name: string; qty: number; unitCents: number; totalCents: number }[] = [];
  for (const item of input.items) {
    const p = condicionalRepository.rawOne(
      'SELECT id, name, product_type, parent_product_id, active FROM products WHERE id = ? AND deleted_at IS NULL',
      item.productId,
    ) as { id: number; name: string; product_type: string; parent_product_id: number | null; active: number } | undefined;
    if (!p || !p.active) return { ok: false, error: `Produto ${item.productId} não encontrado ou inativo.` };
    if (p.product_type === 'variante' && p.parent_product_id === null) {
      return { ok: false, error: `"${p.name}" tem variações — escolha o tamanho/cor que o cliente vai levar.` };
    }
    if (['kit', 'combo', 'produzido', 'servico'].includes(p.product_type)) {
      return { ok: false, error: `"${p.name}" não pode ir em condicional (kit, serviço ou item de produção).` };
    }
    if (!(item.qty > 0)) return { ok: false, error: `Quantidade inválida para "${p.name}".` };
    const unitCents = pricing.resolvePrice(p.id, item.qty, customer.id).unitCents;
    items.push({ productId: p.id, name: p.name, qty: item.qty, unitCents, totalCents: Math.round(unitCents * item.qty) });
  }
  if (!items.length) return { ok: false, error: 'Condicional sem peças.' };

  const total = sumCents(...items.map((i) => i.totalCents));
  let id = 0;
  try {
    condicionalRepository.transaction(() => {
      id = condicionalRepository.create({
        customer_id: customer.id,
        customer_name: customer.name,
        due_date: input.dueDate,
        notes: input.notes?.trim() || null,
        total_cents: total,
        user_id: req.user.id,
        uuid: randomUUID(),
      });
      for (const i of items) {
        condicionalRepository.rawRun(
          `INSERT INTO condicional_items (condicional_id, product_id, product_name, qty, unit_price_cents, total_cents)
           VALUES (?, ?, ?, ?, ?, ?)`,
          id, i.productId, i.name, i.qty, i.unitCents, i.totalCents,
        );
        const move = moveStockRaw(req, i.productId, 'saida', i.qty, 'condicional', 'condicional', id, true);
        if (!move.ok) throw new Error(move.error);
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  audit(req, 'criar', 'condicional', id, null, { total, items: items.length });
  scheduleSyncSoon();
  return { ok: true, id, totalCents: total };
}

/** Devolve ao estoque (e aos lotes de origem) tudo o que saiu. Chamar dentro da transação. */
function returnAllToStock(req: Request, id: number): void {
  const totals = condicionalRepository.raw(
    'SELECT product_id, SUM(qty) AS qty FROM condicional_items WHERE condicional_id = ? GROUP BY product_id',
    id,
  ) as { product_id: number; qty: number }[];
  for (const t of totals) {
    restoreLotsForSale(t.product_id, t.qty, 'condicional', id);
    const move = moveStockRaw(req, t.product_id, 'entrada', t.qty, 'condicional', 'condicional', id, true, null, { skipLot: true });
    if (!move.ok) throw new Error(move.error);
  }
}

function requireOpen(id: number): CondicionalRow {
  const row = condicionalRepository.rawOne(
    'SELECT * FROM condicionais WHERE id = ? AND deleted_at IS NULL',
    id,
  ) as CondicionalRow | undefined;
  if (!row) throw new Error('Condicional não encontrada.');
  if (row.status !== 'aberto') throw new Error(`Esta condicional já foi encerrada (${row.status}).`);
  return row;
}

/** O cliente devolveu tudo: nenhuma venda. */
export function returnCondicional(req: Request, id: number): { ok: true } | { ok: false; error: string } {
  assertAuth(req);
  try {
    condicionalRepository.transaction(() => {
      requireOpen(id);
      returnAllToStock(req, id);
      condicionalRepository.rawRun(
        `UPDATE condicionais SET status = 'devolvido', closed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`,
        id,
      );
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  audit(req, 'devolver', 'condicional', id, { status: 'aberto' }, { status: 'devolvido' });
  scheduleSyncSoon();
  return { ok: true };
}

/** O cliente ficou com peças: elas viram venda, o resto volta ao estoque. */
export function settleCondicional(
  req: Request,
  id: number,
  input: SettleInput,
  opts: { allowPriceOverride?: boolean } = {},
): ReturnType<typeof createSale> {
  assertAuth(req);
  let result: ReturnType<typeof createSale> = { ok: false, error: 'Falha ao acertar a condicional.' };
  try {
    condicionalRepository.transaction(() => {
      const cond = requireOpen(id);
      const taken = condicionalRepository.raw(
        'SELECT id, product_id, qty, unit_price_cents FROM condicional_items WHERE condicional_id = ? ORDER BY id',
        id,
      ) as { id: number; product_id: number; qty: number; unit_price_cents: number }[];
      returnAllToStock(req, id);

      // Vale o preço combinado na saída. Peça que não estava na sacola sai pelo preço do dia.
      const agreed = new Map(taken.map((t) => [t.product_id, t.unit_price_cents]));
      const saleItems = input.items.map((i) => ({
        ...i,
        unitPriceCents: opts.allowPriceOverride && i.unitPriceCents != null ? i.unitPriceCents : agreed.get(i.productId),
      }));
      const sale = createSale(req, { ...input, items: saleItems, customerId: cond.customer_id }, { allowPriceOverride: true });
      if (!sale.ok) throw new Error(sale.error);

      const sold = new Map<number, number>();
      for (const i of input.items) sold.set(i.productId, (sold.get(i.productId) ?? 0) + i.qty);
      for (const t of taken) {
        const kept = Math.min(t.qty, sold.get(t.product_id) ?? 0);
        sold.set(t.product_id, (sold.get(t.product_id) ?? 0) - kept);
        condicionalRepository.rawRun('UPDATE condicional_items SET kept_qty = ? WHERE id = ?', kept, t.id);
      }
      condicionalRepository.rawRun(
        `UPDATE condicionais SET status = 'finalizado', sale_id = ?, closed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`,
        sale.id, id,
      );
      result = sale;
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  audit(req, 'converter', 'condicional', id, { status: 'aberto' }, { status: 'finalizado' });
  scheduleSyncSoon();
  return result;
}
