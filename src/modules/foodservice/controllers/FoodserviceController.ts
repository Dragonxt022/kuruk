import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { audit } from '../../../core/audit/service';
import { advanceItemStatus, advanceTicketStatus, acknowledgeTicket, cancelTicket, finalizePreviousDaysTickets, getItemsForTickets, listBoardTickets, listTickets } from '../kitchen';
import { kitchenRoutingRepository } from '../repositories/KitchenRepository';
import { productRepository } from '../../commercial/repositories/ProductRepository';

export const foodserviceController = {
  listKitchenRouting(_req: Request, res: Response) {
    res.json(
      kitchenRoutingRepository.raw(
        `SELECT kr.*, p.name AS product_name, p.sku
         FROM kitchen_routing kr
         JOIN products p ON p.id = kr.product_id
         WHERE kr.deleted_at IS NULL
         ORDER BY p.name`,
      ),
    );
  },

  createKitchenRouting(req: Request, res: Response) {
    const { productId, station, estimatedMinutes } = req.body ?? {};
    if (!productId) { res.status(400).json({ error: 'productId obrigatorio.' }); return; }
    const product = productRepository.rawOne(
      'SELECT id, deleted_at FROM products WHERE id = ?', productId,
    ) as { id: number; deleted_at: string | null } | undefined;
    if (!product || product.deleted_at) { res.status(404).json({ error: 'Produto nao encontrado.' }); return; }
    const existing = kitchenRoutingRepository.rawOne(
      'SELECT id, deleted_at FROM kitchen_routing WHERE product_id = ?', productId,
    ) as { id: number; deleted_at: string | null } | undefined;
    if (existing && !existing.deleted_at) { res.status(409).json({ error: 'Produto ja esta roteado para a cozinha.' }); return; }
    let id: number;
    if (existing) {
      // Removido antes (soft delete) e agora re-adicionado: a UNIQUE(product_id) impede
      // um novo INSERT na mesma linha, então reativa a linha existente em vez de criar.
      kitchenRoutingRepository.update(existing.id, {
        deleted_at: null,
        station: station ?? null,
        estimated_minutes: estimatedMinutes ?? null,
      });
      id = existing.id;
    } else {
      id = kitchenRoutingRepository.create({
        product_id: productId,
        station: station ?? null,
        estimated_minutes: estimatedMinutes ?? null,
        uuid: randomUUID(),
        origin_machine: req.headers['x-machine'] ?? null,
      });
    }
    audit(req, 'criar_roteamento_cozinha', 'kitchen_routing', id);
    res.status(201).json({ id });
  },

  updateKitchenRouting(req: Request, res: Response) {
    const id = Number(req.params.id);
    const existing = kitchenRoutingRepository.rawOne(
      'SELECT id FROM kitchen_routing WHERE id = ? AND deleted_at IS NULL', id,
    );
    if (!existing) { res.status(404).json({ error: 'Roteamento nao encontrado.' }); return; }
    const { station, estimatedMinutes } = req.body ?? {};
    kitchenRoutingRepository.update(id, { station: station ?? null, estimated_minutes: estimatedMinutes ?? null });
    audit(req, 'editar_roteamento_cozinha', 'kitchen_routing', id);
    res.json({ ok: true });
  },

  deleteKitchenRouting(req: Request, res: Response) {
    const id = Number(req.params.id);
    const existing = kitchenRoutingRepository.rawOne(
      'SELECT id FROM kitchen_routing WHERE id = ? AND deleted_at IS NULL', id,
    );
    if (!existing) { res.status(404).json({ error: 'Roteamento nao encontrado.' }); return; }
    kitchenRoutingRepository.softDelete(id);
    audit(req, 'remover_roteamento_cozinha', 'kitchen_routing', id);
    res.json({ ok: true });
  },

  listKitchenTickets(req: Request, res: Response) {
    const statusFilter = req.query.status
      ? String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    // listTickets devolve unknown[] (a camada de repositório não tipa colunas); aqui só o
    // `id` é lido, então declarar isso é mais honesto — e mais seguro — que um `any[]`.
    // Sem filtro explícito = fila do painel (abertos + poucos entregues sob demanda):
    // nunca o histórico inteiro. `?entregues=1` inclui os últimos entregues.
    const tickets = (statusFilter
      ? listTickets(statusFilter)
      : listBoardTickets(req.query.entregues === '1')) as (Record<string, unknown> & { id: number })[];
    // Itens numa query só (IN) — antes era uma query por ticket (N+1) a cada poll de 5s do KDS.
    const items = getItemsForTickets(tickets.map((t) => t.id)) as (Record<string, unknown> & { ticket_id: number })[];
    const byTicket = new Map<number, unknown[]>();
    for (const item of items) {
      const existing = byTicket.get(item.ticket_id as number);
      if (existing) existing.push(item);
      else byTicket.set(item.ticket_id as number, [item]);
    }
    res.json(tickets.map((t) => ({ ...t, items: byTicket.get(t.id) ?? [] })));
  },

  advanceItemStatusAction(req: Request, res: Response) {
    const ticketId = Number(req.params.ticketId);
    const itemId = Number(req.params.itemId);
    const { status } = req.body ?? {};
    if (!['pendente', 'preparo', 'pronto', 'entregue'].includes(status)) {
      res.status(400).json({ error: 'Status invalido.' }); return;
    }
    const result = advanceItemStatus(req, ticketId, itemId, status);
    if (!result.ok) { res.status(404).json(result); return; }
    res.json({ ok: true });
  },

  advanceTicketStatusAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    const { status } = req.body ?? {};
    if (!['pendente', 'preparo', 'pronto', 'entregue'].includes(status)) {
      res.status(400).json({ error: 'Status invalido.' }); return;
    }
    const result = advanceTicketStatus(req, id, status);
    if (!result.ok) { res.status(404).json(result); return; }
    res.json({ ok: true });
  },

  /** Finaliza de uma vez os pedidos esquecidos em aberto de dias anteriores. */
  finalizePreviousDaysAction(req: Request, res: Response) {
    res.json(finalizePreviousDaysTickets(req));
  },

  /** Cozinha cancela um pedido que já recebeu (item em falta, pedido errado etc.). */
  cancelTicketAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ticket invalido.' }); return;
    }
    const reason = req.body?.reason != null ? String(req.body.reason) : null;
    const result = cancelTicket(req, id, reason);
    if (!result.ok) { res.status(400).json(result); return; }
    res.json({ voidedComandaItems: result.voidedComandaItems });
  },

  /** "Visualizei": para o alarme de novo pedido sem precisar avançar a produção. */
  acknowledgeTicketAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ticket invalido.' }); return;
    }
    const result = acknowledgeTicket(req, id);
    if (!result.ok) { res.status(404).json(result); return; }
    res.json({ ok: true });
  },
};
