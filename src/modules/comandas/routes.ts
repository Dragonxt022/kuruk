import { Router } from 'express';
import { requirePermission } from '../../core/permissions/middleware';
import { requireCapability } from '../../core/capabilities/middleware';
import { validateBody } from '../../shared/validateBody';
import {
  createTableSchema,
  updateTableSchema,
  generateTablesSchema,
  openComandaSchema,
  addComandaItemSchema,
  comandaItemNotesSchema,
  comandaItemQtySchema,
  transferComandaSchema,
  splitComandaSchema,
  mergeComandaSchema,
  readyForPaymentSchema,
  closeComandaSchema,
} from '../../shared/schemas';
import { comandasController } from './controllers/ComandasController';

const router = Router();

router.get('/tables', requireCapability('comandas.mesas'), requirePermission('comandas.tables.manage'), comandasController.listTables);
router.get('/tables/status', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.listTableStatus);
// Histórico de abertura/fechamento e itens vendidos/cancelados por mesa.
router.get('/tables/history', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.tableHistory);
// SSE: a grade recebe a mudança de mesa/comanda assim que acontece (o poll é reserva).
router.get('/tables/events', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.tableEvents);
router.post('/tables', requireCapability('comandas.mesas'), requirePermission('comandas.tables.manage'), validateBody(createTableSchema), comandasController.createTable);
// Geração em lote pela engrenagem de configuração da tela de Mesas.
router.post('/tables/generate', requireCapability('comandas.mesas'), requirePermission('comandas.tables.manage'), validateBody(generateTablesSchema), comandasController.generateTablesAction);
// Impressão em lote dos QRs: monta a folha A4 com todas as mesas. Pode gerar os QR
// que faltam, mas só para quem administra mesas — visualização imprime os existentes.
router.post('/tables/qr-print', requireCapability('comandas.pedido_qr'), requirePermission('comandas.view'), comandasController.printTableQrsAction);
router.put('/tables/:id', requireCapability('comandas.mesas'), requirePermission('comandas.tables.manage'), validateBody(updateTableSchema), comandasController.updateTable);
router.delete('/tables/:id', requireCapability('comandas.mesas'), requirePermission('comandas.tables.manage'), comandasController.deleteTable);

// Pedido pela mesa via QR. O botão só aparece na tela quando a capability está ligada,
// mas a rota confere de novo — um POST direto não pode furar o recurso/plano.
router.get('/tables/:id/qr', requireCapability('comandas.pedido_qr'), requirePermission('comandas.view'), comandasController.getTableQrAction);
router.post('/tables/:id/qr', requireCapability('comandas.pedido_qr'), requirePermission('comandas.tables.manage'), comandasController.generateTableQrAction);
router.delete('/tables/:id/qr', requireCapability('comandas.pedido_qr'), requirePermission('comandas.tables.manage'), comandasController.revokeTableQrAction);

router.get('/comandas', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.listComandas);
// Precisa vir antes de '/comandas/:id', senão "sem-mesa" cai na rota de detalhe.
router.get('/comandas/sem-mesa', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.listComandasSemMesa);
// Também antes de '/comandas/:id': observações prontas por produto (?products=1,2,3).
router.get('/comandas/note-suggestions', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.noteSuggestions);
router.get('/comandas/:id', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.getComanda);
router.get('/comandas/:id/suggestions', requireCapability('comandas.mesas'), requirePermission('comandas.view'), comandasController.suggestions);
router.post('/comandas', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(openComandaSchema), comandasController.openComandaAction);
router.post('/comandas/:id/items', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(addComandaItemSchema), comandasController.addItemAction);
// Observação por item depois do lançamento (modal no clique no nome).
router.put('/comandas/:id/items/:itemId/notes', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(comandaItemNotesSchema), comandasController.updateItemNotesAction);
router.put('/comandas/:id/items/:itemId/qty', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(comandaItemQtySchema), comandasController.updateItemQtyAction);
// "Enviar p/ cozinha" é ação do garçom (mesma permissão de lançar item), não do caixa.
router.post('/comandas/:id/enviar-cozinha', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), comandasController.enviarCozinhaAction);

// Pedido do cliente no QR: o garçom confirma (só então vai à cozinha) ou recusa.
router.post('/comandas/:id/qr-orders/confirm', requireCapability('comandas.pedido_qr'), requirePermission('comandas.manage'), comandasController.confirmQrOrdersAction);
router.post('/comandas/:id/qr-orders/reject', requireCapability('comandas.pedido_qr'), requirePermission('comandas.manage'), comandasController.rejectQrOrdersAction);
// "Viagem" por item: principal e adicionais do mesmo grupo andam juntos.
router.put('/comandas/:id/items/:itemId/takeaway', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), comandasController.setItemTakeawayAction);
router.delete('/comandas/:id/items/:itemId', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), comandasController.voidItemAction);
router.post('/comandas/:id/transfer', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(transferComandaSchema), comandasController.transferAction);
router.post('/comandas/:id/split', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(splitComandaSchema), comandasController.splitAction);
router.post('/comandas/:id/merge', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(mergeComandaSchema), comandasController.mergeAction);
// `comandas.manage` e não uma permissão de venda: chamar o caixa é trabalho de garçom.
router.post('/comandas/:id/ready-for-payment', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), validateBody(readyForPaymentSchema), comandasController.readyForPaymentAction);
// Fechar a conta É uma venda: o garçom (comandas.manage) chama o caixa, não recebe.
router.post('/comandas/:id/close', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), requirePermission('store.sales.create'), validateBody(closeComandaSchema), comandasController.closeComandaAction);
router.post('/comandas/:id/cancel', requireCapability('comandas.mesas'), requirePermission('comandas.manage'), comandasController.cancelComandaAction);

export default router;
