import { BaseRepository, type Row } from '../../../core/database/repository';

export class KitchenRoutingRepository extends BaseRepository {
  constructor() {
    super('kitchen_routing');
  }

  findAllActive(): Row[] {
    return this.raw(
      'SELECT product_id, station, estimated_minutes FROM kitchen_routing WHERE deleted_at IS NULL',
    );
  }

  /** Quais destes produtos estão roteados — a vitrine sinaliza "Cozinha" antes de vender. */
  findRoutedProductIds(productIds: number[]): number[] {
    const ids = [...new Set(productIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) return [];
    const ph = ids.map(() => '?').join(',');
    return (this.raw(
      `SELECT DISTINCT product_id FROM kitchen_routing WHERE product_id IN (${ph}) AND deleted_at IS NULL
       UNION
       -- combo com peça de cozinha também passa pela cozinha
       SELECT DISTINCT ki.kit_product_id FROM kit_items ki
         JOIN kitchen_routing kr ON kr.product_id = ki.component_product_id AND kr.deleted_at IS NULL
        WHERE ki.kit_product_id IN (${ph}) AND ki.deleted_at IS NULL`,
      ...ids, ...ids,
    ) as { product_id: number }[]).map((r) => r.product_id);
  }
}

export const kitchenRoutingRepository = new KitchenRoutingRepository();

export class KitchenTicketRepository extends BaseRepository {
  constructor() {
    super('kitchen_tickets');
  }

  findByUuid(uuid: string): Row | undefined {
    return this.findOneWhere({ uuid } as unknown as Record<string, string | number | boolean | null>);
  }

  // Tie-break por id DESC: tickets criados no mesmo segundo tinham ordem instável
  // entre polls do KDS (cards "pulavam" de posição a cada refresh).
  listByStatus(statusFilter?: string[]): Row[] {
    if (statusFilter?.length) {
      const ph = statusFilter.map(() => '?').join(',');
      return this.raw(
        `SELECT * FROM kitchen_tickets WHERE deleted_at IS NULL AND status IN (${ph}) ORDER BY updated_at DESC, id DESC`,
        ...statusFilter,
      );
    }
    return this.raw('SELECT * FROM kitchen_tickets WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC');
  }

  /**
   * Fila do painel: tudo que está em aberto + só os últimos entregues (limite), sem
   * cancelados. Antes o painel baixava o histórico inteiro a cada poll — em loja com
   * semanas de uso isso passava de milhares de tickets e travava notebooks fracos
   * (além de estourar o limite de parâmetros do `IN (...)` da query de itens).
   */
  listBoard(opts: { entregues: boolean; entreguesLimit: number }): Row[] {
    // Cancelados dos últimos 10 min seguem na lista só para o painel tocar o aviso de
    // cancelamento (ele detecta a transição de status); depois disso somem de vez.
    const open = this.raw(
      `SELECT * FROM kitchen_tickets WHERE deleted_at IS NULL
         AND (status IN ('pendente','preparo','pronto')
              OR (status = 'cancelado' AND updated_at >= datetime('now','-10 minutes')))
       ORDER BY updated_at DESC, id DESC LIMIT 300`,
    );
    if (!opts.entregues) return open;
    const done = this.raw(
      "SELECT * FROM kitchen_tickets WHERE deleted_at IS NULL AND status = 'entregue' ORDER BY updated_at DESC, id DESC LIMIT ?",
      opts.entreguesLimit,
    );
    return [...open, ...done];
  }

  updateStatus(id: number, status: string): void {
    this.update(id, { status } as unknown as Partial<Row>);
  }

  /**
   * Marca o pedido como visto pela cozinha (idempotente). Atualiza só
   * `acknowledged_at`, sem mexer em `updated_at`: confirmar um pedido não pode
   * fazê-lo pular de posição no quadro nem parecer "recém-movimentado".
   */
  acknowledge(id: number): void {
    this.rawRun(
      "UPDATE kitchen_tickets SET acknowledged_at = COALESCE(acknowledged_at, datetime('now')) WHERE id = ? AND deleted_at IS NULL",
      id,
    );
  }

  /**
   * Quantos tickets 'pronto' (aguardando o garçom levar — a coluna "Prontos" do KDS)
   * cada comanda tem. A grade de mesas consome via serviço para marcar "pedido pronto".
   */
  readyCountByComanda(comandaIds: number[]): { comanda_id: number; ready_count: number }[] {
    if (!comandaIds.length) return [];
    const ph = comandaIds.map(() => '?').join(',');
    return this.raw(
      `SELECT source_id AS comanda_id, COUNT(*) AS ready_count
         FROM kitchen_tickets
        WHERE deleted_at IS NULL AND source_type = 'comanda'
          AND source_id IN (${ph}) AND status = 'pronto'
        GROUP BY source_id`,
      ...comandaIds,
    ) as { comanda_id: number; ready_count: number }[];
  }
}

export const kitchenTicketRepository = new KitchenTicketRepository();

export class KitchenTicketItemRepository extends BaseRepository {
  constructor() {
    super('kitchen_ticket_items');
  }

  listByTicket(ticketId: number): Row[] {
    return this.raw(
      'SELECT * FROM kitchen_ticket_items WHERE ticket_id = ? AND deleted_at IS NULL ORDER BY id',
      ticketId,
    );
  }

  /**
   * Quais itens de comanda JÁ foram enviados para a cozinha — "Enviar p/ cozinha" usa
   * isso para mandar só o que é novo (o garçom pode apertar várias vezes sem duplicar).
   * Ticket cancelado não conta: o item volta para a lista do que falta enviar.
   */
  findSentComandaItemIds(comandaItemIds: number[]): number[] {
    if (!comandaItemIds.length) return [];
    const ph = comandaItemIds.map(() => '?').join(',');
    return (this.raw(
      `SELECT DISTINCT kti.comanda_item_id
         FROM kitchen_ticket_items kti
         JOIN kitchen_tickets kt ON kt.id = kti.ticket_id
        WHERE kti.comanda_item_id IN (${ph})
          AND kti.deleted_at IS NULL
          AND kt.deleted_at IS NULL
          AND kt.status != 'cancelado'`,
      ...comandaItemIds,
    ) as { comanda_item_id: number }[]).map((r) => r.comanda_item_id);
  }

  /**
   * Status de produção de cada item da comanda, ignorando tickets cancelados (o item
   * volta a contar como "a enviar"). A ordenação por id DESC deixa o vínculo mais
   * recente por primeiro — é o status que o garçom vê depois de um reenvio.
   */
  findStatusByComandaItemIds(comandaItemIds: number[]): { comanda_item_id: number; status: string }[] {
    if (!comandaItemIds.length) return [];
    const ph = comandaItemIds.map(() => '?').join(',');
    return this.raw(
      `SELECT kti.comanda_item_id, kti.status
         FROM kitchen_ticket_items kti
         JOIN kitchen_tickets kt ON kt.id = kti.ticket_id
        WHERE kti.comanda_item_id IN (${ph})
          AND kti.deleted_at IS NULL
          AND kt.deleted_at IS NULL
          AND kt.status != 'cancelado'
        -- combo tem várias peças: vale a mais atrasada do envio mais recente
        ORDER BY kt.id DESC,
                 CASE kti.status WHEN 'pendente' THEN 0 WHEN 'preparo' THEN 1 WHEN 'pronto' THEN 2 ELSE 3 END`,
      ...comandaItemIds,
    ) as { comanda_item_id: number; status: string }[];
  }

  /** Itens de vários tickets numa query só — o painel mapeia N tickets sem N+1. */
  listByTickets(ticketIds: number[]): Row[] {
    if (!ticketIds.length) return [];
    const ph = ticketIds.map(() => '?').join(',');
    return this.raw(
      `SELECT * FROM kitchen_ticket_items WHERE ticket_id IN (${ph}) AND deleted_at IS NULL ORDER BY id`,
      ...ticketIds,
    );
  }

  /**
   * Propaga o status do ticket inteiro para os itens que ainda não terminaram. Itens já
   * entregues ficam como estão no AVANÇO — para rebaixar o pedido existe
   * `revertItemsAbove`, chamado quando a cozinha volta uma etapa de propósito.
   */
  advanceOpenItems(ticketId: number, status: string): void {
    this.rawRun(
      `UPDATE kitchen_ticket_items SET status = ?, updated_at = datetime('now')
       WHERE ticket_id = ? AND deleted_at IS NULL AND status != 'entregue'`,
      status, ticketId,
    );
  }

  /**
   * O pedido voltou de etapa: rebaixa somente os itens que estavam À FRENTE do alvo.
   * Item que já estava atrasado (ex.: ainda pendente) não é tocado — voltar o pedido
   * não pode "avançar" ninguém.
   */
  revertItemsAbove(ticketId: number, status: string, ahead: string[]): void {
    if (!ahead.length) return;
    const ph = ahead.map(() => '?').join(',');
    this.rawRun(
      `UPDATE kitchen_ticket_items SET status = ?, updated_at = datetime('now')
       WHERE ticket_id = ? AND deleted_at IS NULL AND status IN (${ph})`,
      status, ticketId, ...ahead,
    );
  }

  findInTicket(itemId: number, ticketId: number): Row | undefined {
    return this.rawOne(
      'SELECT id, status FROM kitchen_ticket_items WHERE id = ? AND ticket_id = ? AND deleted_at IS NULL',
      itemId, ticketId,
    );
  }

  distinctStatusesByTicket(ticketId: number): Row[] {
    return this.raw(
      'SELECT DISTINCT status FROM kitchen_ticket_items WHERE ticket_id = ? AND deleted_at IS NULL',
      ticketId,
    );
  }

  updateItemStatus(id: number, status: string): void {
    this.update(id, { status } as unknown as Partial<Row>);
  }
}

export const kitchenTicketItemRepository = new KitchenTicketItemRepository();
