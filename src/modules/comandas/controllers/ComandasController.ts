import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { audit } from '../../../core/audit/service';
import { getService, hasService } from '../../../core/services/registry';
import type { FoodserviceKitchenService } from '../../foodservice/setup';
import { openComanda, addItem, updateItemNotes, updateItemQty, sendToKitchen, voidItem, transfer, split, merge, closeComanda, cancelComanda, setReadyForPayment } from '../comandas';
import { storeTableRepository } from '../repositories/StoreTableRepository';
import { comandaRepository, comandaItemRepository } from '../repositories/ComandaRepository';
import { notifyTableEvents, subscribeTableEvents } from '../tableEvents';
import { suggestFor } from '../suggestions';
import { suggestNotes } from '../noteSuggestions';
import { generateTables, listTableHistory } from '../tables';
import { generateTableQr, getTableQr, getTableQrsForPrint, revokeTableQr } from '../qr';
import { confirmQrOrders, rejectPendingQrOrders, rejectQrOrders, setItemTakeaway } from '../qrOrder';

export const comandasController = {
  listTables(_req: Request, res: Response) {
    res.json(storeTableRepository.findAll({ orderBy: 'sort_order' }));
  },

  /** QR já gerado para a mesa (a modal reabre no mesmo código, sem rotacionar). */
  async getTableQrAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Mesa inválida.' });
      return;
    }
    const data = await getTableQr(id);
    if (!data) {
      res.status(404).json({ error: 'Esta mesa ainda não tem QR.' });
      return;
    }
    res.json(data);
  },

  /** Gera (ou rotaciona, com `{ rotate: true }`) o QR da mesa no Cloud. */
  async generateTableQrAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Mesa inválida.' });
      return;
    }
    const result = await generateTableQr(req, id, req.body?.rotate === true);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    notifyTableEvents();
    res.status(201).json(result.data);
  },

  async revokeTableQrAction(req: Request, res: Response) {
    const id = Number(req.params.id);
    const result = await revokeTableQr(req, id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    notifyTableEvents();
    res.json({ ok: true });
  },

  /** Impressão em lote: devolve o QR de todas as mesas para a folha A4 da tela. */
  async printTableQrsAction(req: Request, res: Response) {
    const result = await getTableQrsForPrint(req);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result.data);
  },

  /**
   * Grade de mesas: além do status, leva a comanda aberta de cada uma e o aviso
   * "quer pagar" que o garçom manda do celular — é assim que o caixa descobre qual
   * mesa chamou sem precisar passar de mesa em mesa.
   *
   * O GROUP BY é rede de proteção: `openComanda` só abre comanda em mesa livre, então
   * o normal é no máximo uma por mesa. Se por algum motivo houver duas, sem ele a
   * mesa apareceria duplicada na grade. Com MAX(c.id), o SQLite traz as demais colunas
   * de `c` da própria linha do máximo — a comanda mais recente.
   */
  listTableStatus(_req: Request, res: Response) {
    // A grade não pode ser servida de cache: um 304 logo depois do SSE faria a tela
    // continuar mostrando a mesa livre/ocupada antiga.
    res.setHeader('Cache-Control', 'no-store');
    const tables = storeTableRepository.raw(
      `SELECT t.*, MAX(c.id) AS comanda_id, c.ready_for_payment_at, c.opened_at AS comanda_opened_at,
              (SELECT COUNT(*) FROM qr_orders q
                 JOIN comandas c2 ON c2.id = q.comanda_id
                WHERE c2.table_id = t.id AND c2.status = 'aberta' AND c2.deleted_at IS NULL
                  AND q.status = 'pendente' AND q.deleted_at IS NULL) AS qr_pending_count
         FROM store_tables t
         LEFT JOIN comandas c
           ON c.table_id = t.id AND c.status = 'aberta' AND c.deleted_at IS NULL
        WHERE t.deleted_at IS NULL
        GROUP BY t.id
        ORDER BY t.sort_order`,
    ) as Record<string, unknown>[];

    // Tickets 'pronto' da cozinha por comanda aberta: a mesa ganha o selo "Pedido
    // pronto" quando existe algo aguardando o garçom levar. Melhor via serviço do
    // foodservice (regra de cross-module) — sem módulo, campo fica 0.
    const readyByComanda = new Map<number, number>();
    if (hasService('foodservice.kitchen')) {
      const comandaIds = tables
        .map((t) => Number(t.comanda_id))
        .filter((id) => Number.isFinite(id) && id > 0);
      for (const row of getService<FoodserviceKitchenService>('foodservice.kitchen').readyTicketCountByComanda(comandaIds)) {
        readyByComanda.set(row.comandaId, row.readyCount);
      }
    }

    // `store_tables.status` é espelho da comanda aberta (é o que `openComanda` mantém),
    // mas pode ficar defasado quando o sync aplica mesa e comanda em registros separados.
    // A grade reconcilia a divergência na leitura: mostra o estado real e corrige o
    // espelho para que `transfer`, remover mesa e o próprio QR não recusem uma mesa livre
    // com "Mesa já está ocupada".
    let corrigidas = 0;
    for (const t of tables) {
      const comandaId = Number(t.comanda_id);
      const temComanda = Number.isFinite(comandaId) && comandaId > 0;
      const status = String(t.status ?? '');
      if (temComanda && status !== 'ocupada') {
        storeTableRepository.occupy(Number(t.id));
        t.status = 'ocupada';
        corrigidas++;
      } else if (!temComanda && status !== 'livre') {
        storeTableRepository.free(Number(t.id));
        t.status = 'livre';
        corrigidas++;
      }
    }
    if (corrigidas) notifyTableEvents();

    // Informação rápida de cada mesa ocupada: há quanto tempo a comanda está aberta e quanto
    // já foi pedido. A hora vem do histórico (`abrir_comanda`) porque `comandas` não guarda a
    // data de abertura; sem o registro (dado antigo/sync) o campo vai nulo e a tela só omite.
    const comandaIdsAbertas = tables
      .map((t) => Number(t.comanda_id))
      .filter((id) => Number.isFinite(id) && id > 0);
    const openedAtByComanda = new Map<number, string>();
    const totalByComanda = new Map<number, number>();
    const itemsByComanda = new Map<number, number>();
    if (comandaIdsAbertas.length) {
      const marks = comandaIdsAbertas.map(() => '?').join(',');
      const opened = storeTableRepository.raw(
        `SELECT entity_id, MIN(created_at) AS at FROM audit_logs
          WHERE entity = 'comanda' AND action = 'abrir_comanda' AND entity_id IN (${marks})
          GROUP BY entity_id`,
        ...comandaIdsAbertas.map((id) => String(id)),
      ) as { entity_id: string; at: string }[];
      for (const row of opened) openedAtByComanda.set(Number(row.entity_id), String(row.at));
      const totals = storeTableRepository.raw(
        `SELECT comanda_id, CAST(SUM(ROUND(qty * unit_price_cents)) AS INTEGER) AS total, COUNT(*) AS n
           FROM comanda_items
          WHERE comanda_id IN (${marks}) AND voided_at IS NULL AND deleted_at IS NULL
          GROUP BY comanda_id`,
        ...comandaIdsAbertas,
      ) as { comanda_id: number; total: number; n: number }[];
      for (const row of totals) {
        totalByComanda.set(Number(row.comanda_id), Number(row.total) || 0);
        itemsByComanda.set(Number(row.comanda_id), Number(row.n) || 0);
      }
    }

    res.json(tables.map((t) => {
      const comandaId = Number(t.comanda_id);
      const temComanda = Number.isFinite(comandaId) && comandaId > 0;
      if (temComanda && comandaRepository.findEmptyByTable(Number(t.id)) === comandaId) {
        return {
          ...t, status: 'livre', comanda_id: null, comanda_opened_at: null, ready_for_payment_at: null,
          kitchen_ready_count: 0, opened_at: null, total_cents: 0, items_count: 0,
        };
      }
      return {
        ...t,
        kitchen_ready_count: temComanda ? (readyByComanda.get(comandaId) ?? 0) : 0,
        opened_at: temComanda ? ((t.comanda_opened_at as string | null) ?? openedAtByComanda.get(comandaId) ?? null) : null,
        total_cents: temComanda ? (totalByComanda.get(comandaId) ?? 0) : 0,
        items_count: temComanda ? (itemsByComanda.get(comandaId) ?? 0) : 0,
      };
    }));
  },

  /**
   * SSE da grade: avisa todas as telas abertas assim que algo muda em mesa/comanda.
   * O `EventSource` reconecta sozinho se a conexão cair; o poll da tela é a reserva.
   */
  tableEvents(_req: Request, res: Response) {
    subscribeTableEvents(res);
  },

  createTable(req: Request, res: Response) {
    const { label, sortOrder } = req.body ?? {};
    if (!label) { res.status(400).json({ error: 'label obrigatorio.' }); return; }
    const id = storeTableRepository.create({
      label: String(label).trim(),
      sort_order: sortOrder ?? 0,
      uuid: randomUUID(),
      origin_machine: req.headers['x-machine'] ?? null,
    });
    audit(req, 'criar_mesa', 'table', id);
    notifyTableEvents();
    res.status(201).json({ id });
  },

  /** Geração em lote pela engrenagem: numera em sequência e pula o que já existe. */
  generateTablesAction(req: Request, res: Response) {
    const { base, start, count, pad } = req.body ?? {};
    const result = generateTables(req, { base, start, count, pad });
    notifyTableEvents();
    res.status(201).json(result);
  },

  /**
   * Histórico de ocupação: sessões de comanda (inclusive as já fechadas ou
   * canceladas) com itens vendidos/anulados e a trilha de quem abriu/fechou.
   */
  tableHistory(req: Request, res: Response) {
    const tableId = req.query.tableId != null && req.query.tableId !== ''
      ? Number(req.query.tableId)
      : undefined;
    if (tableId != null && (!Number.isInteger(tableId) || tableId <= 0)) {
      res.status(400).json({ error: 'tableId invalido.' }); return;
    }
    const limit = req.query.limit != null && req.query.limit !== ''
      ? Number(req.query.limit)
      : undefined;
    if (limit != null && (!Number.isInteger(limit) || limit <= 0 || limit > 200)) {
      res.status(400).json({ error: 'limit deve ficar entre 1 e 200.' }); return;
    }
    // Como a grade, o histórico não pode vir de cache: logo depois de fechar uma
    // mesa o log precisa mostrar o fechamento.
    res.setHeader('Cache-Control', 'no-store');
    res.json(listTableHistory({ tableId, limit }));
  },

  updateTable(req: Request, res: Response) {
    const id = Number(req.params.id);
    const existing = storeTableRepository.rawOne('SELECT id FROM store_tables WHERE id = ? AND deleted_at IS NULL', id);
    if (!existing) { res.status(404).json({ error: 'Mesa nao encontrada.' }); return; }
    const { label, sortOrder } = req.body ?? {};
    const data: Record<string, unknown> = {};
    if (label !== undefined) data.label = label;
    if (sortOrder !== undefined) data.sort_order = sortOrder;
    if (Object.keys(data).length) storeTableRepository.update(id, data);
    audit(req, 'editar_mesa', 'table', id);
    notifyTableEvents();
    res.json({ ok: true });
  },

  deleteTable(req: Request, res: Response) {
    const id = Number(req.params.id);
    const existing = storeTableRepository.rawOne(
      "SELECT id, status FROM store_tables WHERE id = ? AND deleted_at IS NULL", id,
    ) as { id: number; status: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'Mesa nao encontrada.' }); return; }
    const vazia = comandaRepository.findEmptyByTable(id);
    if (existing.status !== 'livre' && !vazia) { res.status(400).json({ error: 'Mesa ocupada nao pode ser removida.' }); return; }
    if (vazia) comandaRepository.cancel(vazia);
    storeTableRepository.softDelete(id);
    audit(req, 'remover_mesa', 'table', id);
    notifyTableEvents();
    res.json({ ok: true });
  },

  readyForPaymentAction(req: Request, res: Response) {
    const pronta = req.body?.pronta !== false;
    const result = setReadyForPayment(req, Number(req.params.id), pronta);
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.json({ ok: true, pronta });
  },

  listComandas(req: Request, res: Response) {
    const status = req.query.status ? String(req.query.status) : undefined;
    let sql = `SELECT c.*, t.label AS table_label
      FROM comandas c
      LEFT JOIN store_tables t ON t.id = c.table_id
      WHERE c.deleted_at IS NULL`;
    const params: unknown[] = [];
    if (status) { sql += ' AND c.status = ?'; params.push(status); }
    sql += ' ORDER BY c.id DESC';
    res.json(comandaRepository.raw(sql, ...params));
  },

  /**
   * Comandas abertas sem mesa — principalmente as criadas pela divisão. A grade de
   * Mesas só tem cards de mesa; sem esta lista a comanda dividida "sumia" para quem
   * não estava na tela de destino.
   */
  listComandasSemMesa(_req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const rows = comandaRepository.raw(
      `SELECT c.id, c.customer_id, cu.name AS customer_name,
              c.ready_for_payment_at, c.updated_at,
              CAST(COALESCE(SUM(ROUND(ci.qty * ci.unit_price_cents)), 0) AS INTEGER) AS total_cents,
              COUNT(ci.id) AS items_count
         FROM comandas c
         LEFT JOIN comanda_items ci
           ON ci.comanda_id = c.id AND ci.deleted_at IS NULL AND ci.voided_at IS NULL
         LEFT JOIN customers cu ON cu.id = c.customer_id
        WHERE c.status = 'aberta' AND c.deleted_at IS NULL AND c.table_id IS NULL
        GROUP BY c.id
        ORDER BY c.id DESC`,
    );
    res.json(rows);
  },

  getComanda(req: Request, res: Response) {
    const id = Number(req.params.id);
    const comanda = comandaRepository.rawOne(
      `SELECT c.*, t.label AS table_label
       FROM comandas c
       LEFT JOIN store_tables t ON t.id = c.table_id
       WHERE c.id = ? AND c.deleted_at IS NULL`,
      id,
    );
    if (!comanda) { res.status(404).json({ error: 'Comanda nao encontrada.' }); return; }
    // A foto e o SKU vêm do produto (o item só congela nome e preço): é o PDV que
    // precisa deles ao reabrir a comanda para fechar a conta — sem o JOIN, o carrinho
    // aparecia com o quadradinho cinza de "sem imagem" mesmo em produto fotografado.
    // LEFT JOIN porque o produto pode ter sido excluído depois do lançamento.
    const items = comandaItemRepository.raw(
      `SELECT ci.*, p.image_url, p.sku, p.unit, p.product_type
         FROM comanda_items ci
         LEFT JOIN products p ON p.id = ci.product_id
        WHERE ci.comanda_id = ? AND ci.deleted_at IS NULL AND ci.voided_at IS NULL
        ORDER BY ci.id`,
      id,
    ) as Record<string, unknown>[];

    // A tela precisa distinguir três estados por item: não é de cozinha, ainda falta
    // enviar e já foi enviado. O vínculo real mora em kitchen_ticket_items; consultamos
    // pelo serviço do foodservice para o módulo continuar opcional.
    const routedProducts = new Set<number>();
    const kitchenStatusByItem = new Map<number, string>();
    if (hasService('foodservice.kitchen')) {
      try {
        const kitchen = getService<FoodserviceKitchenService>('foodservice.kitchen');
        const productIds = items
          .map((item) => Number(item.product_id))
          .filter((productId) => Number.isInteger(productId) && productId > 0);
        const comandaItemIds = items
          .map((item) => Number(item.id))
          .filter((itemId) => Number.isInteger(itemId) && itemId > 0);
        for (const productId of kitchen.findRoutedProductIds(productIds)) routedProducts.add(productId);
        for (const row of kitchen.findStatusByComandaItemIds(comandaItemIds)) {
          if (!kitchenStatusByItem.has(row.comandaItemId)) kitchenStatusByItem.set(row.comandaItemId, row.status);
        }
      } catch { /* sem a cozinha, a comanda continua abrindo normalmente */ }
    }

    const kitchenItems = items.map((item) => {
      const kitchenStatus = kitchenStatusByItem.get(Number(item.id)) ?? null;
      return {
        ...item,
        // Produto fora do roteamento atual mas já enviado continua sinalizado como cozinha:
        // o ticket é a prova de que a produção existe.
        goes_to_kitchen: routedProducts.has(Number(item.product_id)) || kitchenStatus != null,
        kitchen_sent: kitchenStatus != null,
        kitchen_status: kitchenStatus,
      };
    });
    const qrPending = comandaRepository.raw(
      `SELECT q.id, q.order_uuid, q.status, q.created_at, q.rejection_reason,
              (SELECT COUNT(*) FROM comanda_items ci
                WHERE ci.qr_order_id = q.id AND ci.deleted_at IS NULL AND ci.voided_at IS NULL) AS items_count
         FROM qr_orders q
        WHERE q.comanda_id = ? AND q.deleted_at IS NULL AND q.status = 'pendente'
        ORDER BY q.id`,
      id,
    );
    res.json({ ...comanda, items: kitchenItems, qr_pending: qrPending });
  },

  openComandaAction(req: Request, res: Response) {
    const { tableId, customerId, notes } = req.body ?? {};
    const result = openComanda(req, { tableId, customerId, notes });
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.status(201).json({ id: result.id });
  },

  /**
   * Sugestões de venda para a comanda: ids de produtos que combinam com o que já foi
   * lançado (aprendido do histórico da loja). Calculado no servidor local, sem rede externa.
   */
  suggestions(req: Request, res: Response) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'Comanda invalida.' }); return; }
    const rows = comandaItemRepository.raw(
      `SELECT DISTINCT product_id FROM comanda_items
        WHERE comanda_id = ? AND deleted_at IS NULL AND voided_at IS NULL`,
      id,
    ) as { product_id: number }[];
    res.json({ suggestions: suggestFor(rows.map((r) => r.product_id), { limit: 8 }) });
  },

  /** Observações prontas de cada produto: o que a loja já usa, ingredientes e tipo. */
  noteSuggestions(req: Request, res: Response) {
    const ids = String(req.query.products ?? '').split(',').map(Number);
    res.json({ products: suggestNotes(ids) });
  },

  addItemAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const { productId, qty, notes, lineGroupUuid } = req.body ?? {};
    if (!productId || !qty) { res.status(400).json({ error: 'productId e qty obrigatorios.' }); return; }
    const result = addItem(req, comandaId, { productId, qty, notes, lineGroupUuid });
    if (!result.ok) { res.status(400).json(result); return; }
    // Item novo desmarca o "Quer pagar": a grade precisa perder o aviso na hora.
    notifyTableEvents();
    res.status(201).json({ id: result.id });
  },

  voidItemAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const itemId = Number(req.params.itemId);
    const result = voidItem(req, comandaId, itemId);
    if (!result.ok) { res.status(400).json(result); return; }
    // Pode ter removido o último item que estava pronto na cozinha (selo da mesa).
    notifyTableEvents();
    res.json({ ok: true, voided: result.voided });
  },

  updateItemNotesAction(req: Request, res: Response) {
    const { notes } = req.body ?? {};
    const result = updateItemNotes(req, Number(req.params.id), Number(req.params.itemId), typeof notes === 'string' ? notes : null);
    if (!result.ok) { res.status(400).json(result); return; }
    // Sem `ok`: com ele o envelope devolveria só o texto, e não o objeto.
    res.json({ kitchen: result.kitchen });
  },

  updateItemQtyAction(req: Request, res: Response) {
    const { qty } = req.body ?? {};
    const result = updateItemQty(req, Number(req.params.id), Number(req.params.itemId), Number(qty));
    if (!result.ok) { res.status(400).json(result); return; }
    // A alteração de quantidade também desmarca o "Quer pagar".
    notifyTableEvents();
    res.json({ kitchen: result.kitchen });
  },

  /** Garçom confirmou o pedido do cliente no QR: manda só a rodada dele à cozinha. */
  confirmQrOrdersAction(req: Request, res: Response) {
    const orderUuid = req.body?.orderUuid ? String(req.body.orderUuid) : undefined;
    const result = confirmQrOrders(req, Number(req.params.id), orderUuid);
    if (!result.ok) { res.status(400).json(result); return; }
    // `unrouted`: itens do pedido que não estão no roteamento da cozinha. A tela avisa
    // o garçom em vez de dizer "confirmado" para um pedido que chegou incompleto lá.
    res.json({ sent: result.sent, orders: result.orders, unrouted: result.unrouted });
  },

  /** Garçom recusou (brincadeira/criança/item em falta): anula a rodada e avisa o celular. */
  rejectQrOrdersAction(req: Request, res: Response) {
    const orderUuid = req.body?.orderUuid ? String(req.body.orderUuid) : undefined;
    const reason = req.body?.reason != null ? String(req.body.reason) : null;
    const result = rejectQrOrders(req, Number(req.params.id), orderUuid, reason);
    if (!result.ok) { res.status(400).json(result); return; }
    res.json({ orders: result.orders });
  },

  /** "Viagem" por item (principal + adicionais do mesmo grupo). */
  setItemTakeawayAction(req: Request, res: Response) {
    const paraViagem = req.body?.paraViagem === true || req.body?.paraViagem === 1;
    const result = setItemTakeaway(req, Number(req.params.id), Number(req.params.itemId), paraViagem);
    if (!result.ok) { res.status(400).json(result); return; }
    res.json({ ok: true, paraViagem, kitchen: result.kitchen });
  },

  enviarCozinhaAction(req: Request, res: Response) {
    const serviceType = req.body?.serviceType === 'entrega' ? 'entrega' : 'local';
    const result = sendToKitchen(req, Number(req.params.id), serviceType);
    if (!result.ok) { res.status(400).json(result); return; }
    // Sem a chave 'ok': o envelope de resposta colapsaria {ok,...} num escalar
    // solto; assim chega como data.{sent,estimatedMinutes}, forma estável.
    // `unrouted` viaja junto para a tela avisar o que NÃO foi para a cozinha.
    res.json({ sent: result.sent, estimatedMinutes: result.estimatedMinutes, unrouted: result.unrouted });
  },

  transferAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const { tableId } = req.body ?? {};
    if (!tableId) { res.status(400).json({ error: 'tableId obrigatorio.' }); return; }
    const result = transfer(req, comandaId, tableId);
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.json({ ok: true });
  },

  splitAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const { itemIds } = req.body ?? {};
    if (!itemIds?.length) { res.status(400).json({ error: 'itemIds obrigatorio.' }); return; }
    const result = split(req, comandaId, itemIds);
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.json({ newComandaId: result.newComandaId });
  },

  mergeAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const { sourceComandaId } = req.body ?? {};
    if (!sourceComandaId) { res.status(400).json({ error: 'sourceComandaId obrigatorio.' }); return; }
    const result = merge(req, comandaId, sourceComandaId);
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.json({ ok: true });
  },

  closeComandaAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    const { payments, discountCents, surchargeCents, discountReason, customerId, customerName, clientRequestId } = req.body ?? {};
    if (!payments?.length) { res.status(400).json({ error: 'payments obrigatorio.' }); return; }
    const result = closeComanda(req, comandaId, { payments, discountCents, surchargeCents, discountReason, customerId, customerName, clientRequestId });
    if (!result.ok) { res.status(400).json(result); return; }
    // A mesa volta a ficar livre: avisa a grade antes mesmo de responder.
    notifyTableEvents();
    res.json({ saleId: result.saleId });
  },

  cancelComandaAction(req: Request, res: Response) {
    const comandaId = Number(req.params.id);
    // O celular de quem pediu pelo QR ficaria "aguardando" para sempre.
    rejectPendingQrOrders(req, comandaId, 'A conta da mesa foi cancelada.');
    const result = cancelComanda(req, comandaId);
    if (!result.ok) { res.status(400).json(result); return; }
    notifyTableEvents();
    res.json({ ok: true });
  },
};
