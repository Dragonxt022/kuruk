/**
 * Regressões da cozinha (KDS):
 * - transferir a comanda de mesa atualiza o rótulo da mesa nos tickets abertos;
 * - unir comandas leva os tickets da origem para a comanda destino (com a mesa dela);
 * - item entregue + item pronto mantém o pedido em 'pronto' (antes voltava p/ 'preparo');
 * - "finalizar pedidos de dias anteriores" entrega só o que é de antes de hoje.
 */
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { createServer } from '../core/server';
import { getSqlite } from '../core/database/connection';
import { resetTestDb, activateTestLicense } from './resetTestDb';
import { unwrap } from './testUtils';

const PORT = Number(process.env.KURUK_PORT ?? 3791);
const base = `http://localhost:${PORT}`;
let failures = 0;
function check(label: string, ok: boolean, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}
async function api(path: string, opts: RequestInit = {}, cookie?: string) {
  return fetch(`${base}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

async function main() {
  resetTestDb(); migrateUp(); runSeeds(); activateTestLicense();
  const { app } = await createServer();
  const server = app.listen(PORT);
  const db = getSqlite();

  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) });
  const admin = `kuruk_session=${(r.headers.get('set-cookie') ?? '').match(/kuruk_session=([^;]+)/)![1]}`;
  await api('/api/finance/cash/open', { method: 'POST', body: JSON.stringify({ openingCents: 5000 }) }, admin);
  await api('/api/core/capabilities/foodservice.cozinha', { method: 'PUT', body: JSON.stringify({ enabled: true }) }, admin);
  await api('/api/core/capabilities/comandas.mesas', { method: 'PUT', body: JSON.stringify({ enabled: true }) }, admin);

  const prato = await unwrap<{ id: number }>(await api('/api/commercial/products', { method: 'POST', body: JSON.stringify({ name: 'Prato', priceCents: 2000 }) }, admin));
  const suco = await unwrap<{ id: number }>(await api('/api/commercial/products', { method: 'POST', body: JSON.stringify({ name: 'Suco', priceCents: 800 }) }, admin));
  await api('/api/foodservice/kitchen-routing', { method: 'POST', body: JSON.stringify({ productId: prato.id }) }, admin);
  await api('/api/foodservice/kitchen-routing', { method: 'POST', body: JSON.stringify({ productId: suco.id }) }, admin);
  const m1 = await unwrap<{ id: number }>(await api('/api/comandas/tables', { method: 'POST', body: JSON.stringify({ label: 'Mesa 1' }) }, admin));
  const m2 = await unwrap<{ id: number }>(await api('/api/comandas/tables', { method: 'POST', body: JSON.stringify({ label: 'Mesa 2' }) }, admin));
  const m3 = await unwrap<{ id: number }>(await api('/api/comandas/tables', { method: 'POST', body: JSON.stringify({ label: 'Mesa 3' }) }, admin));

  async function pedido(tableId: number) {
    const c = await unwrap<{ id: number }>(await api('/api/comandas/comandas', { method: 'POST', body: JSON.stringify({ tableId }) }, admin));
    await api(`/api/comandas/comandas/${c.id}/items`, { method: 'POST', body: JSON.stringify({ productId: prato.id, qty: 1 }) }, admin);
    await api(`/api/comandas/comandas/${c.id}/items`, { method: 'POST', body: JSON.stringify({ productId: suco.id, qty: 1 }) }, admin);
    await api(`/api/comandas/comandas/${c.id}/enviar-cozinha`, { method: 'POST', body: JSON.stringify({}) }, admin);
    return c.id;
  }
  const ticketDe = (comandaId: number) =>
    db.prepare("SELECT id, table_label, source_id, status FROM kitchen_tickets WHERE source_type='comanda' AND source_id = ?").get(comandaId) as
      { id: number; table_label: string | null; source_id: number; status: string } | undefined;

  // ── Transferir de mesa ──
  const c1 = await pedido(m1.id);
  check('ticket nasce com a Mesa 1', ticketDe(c1)?.table_label === 'Mesa 1', String(ticketDe(c1)?.table_label));
  const tr = await api(`/api/comandas/comandas/${c1}/transfer`, { method: 'POST', body: JSON.stringify({ tableId: m2.id }) }, admin);
  check('transferência OK', tr.status === 200);
  check('ticket da cozinha passa a mostrar a Mesa 2', ticketDe(c1)?.table_label === 'Mesa 2', String(ticketDe(c1)?.table_label));

  // ── Unir comandas ──
  const c3 = await pedido(m3.id);
  const mg = await api(`/api/comandas/comandas/${c1}/merge`, { method: 'POST', body: JSON.stringify({ sourceComandaId: c3 }) }, admin);
  check('união OK', mg.status === 200, String(mg.status));
  const tUnido = db.prepare("SELECT table_label, source_id FROM kitchen_tickets WHERE id = (SELECT MAX(id) FROM kitchen_tickets)").get() as { table_label: string | null; source_id: number };
  check('ticket da comanda unida segue a comanda/mesa destino', tUnido.source_id === c1 && tUnido.table_label === 'Mesa 2', JSON.stringify(tUnido));

  // ── Item entregue + item pronto não rebaixa o pedido ──
  const t = ticketDe(c1)!;
  const itens = db.prepare('SELECT id FROM kitchen_ticket_items WHERE ticket_id = ? ORDER BY id').all(t.id) as { id: number }[];
  const put = (item: number, status: string) =>
    api(`/api/foodservice/kitchen/tickets/${t.id}/items/${item}/status`, { method: 'PUT', body: JSON.stringify({ status }) }, admin);
  await put(itens[0].id, 'pronto');
  await put(itens[1].id, 'pronto');
  await put(itens[0].id, 'entregue');
  const st = (db.prepare('SELECT status FROM kitchen_tickets WHERE id = ?').get(t.id) as { status: string }).status;
  check('um item entregue e outro pronto → pedido continua pronto', st === 'pronto', st);

  // ── Finalizar pedidos de dias anteriores ──
  const c4 = await pedido(m1.id);
  const velho = ticketDe(c4)!;
  db.prepare("UPDATE kitchen_tickets SET created_at = datetime('now','-2 days') WHERE id = ?").run(velho.id);
  const c5 = await pedido(m3.id);
  const hoje = ticketDe(c5)!;
  const fin = await api('/api/foodservice/kitchen/tickets/finalize-previous-days', { method: 'POST' }, admin);
  const finBody = await unwrap<{ finalized: number }>(fin);
  check('finalizar dias anteriores responde', fin.status === 200 && finBody.finalized === 1, JSON.stringify(finBody));
  check('ticket antigo virou entregue', ticketDe(c4)!.status === 'entregue');
  check('ticket de hoje continua pendente', ticketDe(c5)!.status === 'pendente' && hoje.id === ticketDe(c5)!.id);

  server.close();
  console.log(failures ? `\n${failures} FALHA(S)` : '\nCozinha (mesa/status/ontem): TODOS OS TESTES PASSARAM');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
