/**
 * Teste de extensão da Fase 3/4: PIN de administrador (confirmação de ações críticas
 * no PDV) e relatório completo de fechamento de caixa (imprimível).
 */
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { createServer } from '../core/server';
import { getSqlite, closeDb } from '../core/database/connection';
import { resetTestDb, activateTestLicense } from './resetTestDb';
import { unwrap } from './testUtils';

const PORT = Number(process.env.KURUK_PORT ?? 3745);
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

async function loginAs(u: string, p: string): Promise<string | null> {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
  if (!r.ok) return null;
  const m = (r.headers.get('set-cookie') ?? '').match(/kuruk_session=([^;]+)/);
  return m ? `kuruk_session=${m[1]}` : null;
}

async function main() {
  resetTestDb();
  migrateUp();
  runSeeds();
  activateTestLicense();
  const { app } = await createServer();
  const server = app.listen(PORT);
  const db = getSqlite();

  try {
    const admin = await loginAs('admin', 'admin');
    check('login admin', admin !== null);

    // ---------- PIN de administrador ----------
    const statusBefore = await unwrap<{ configured: boolean }>(await api('/api/security/pin/status', {}, admin!));
    check('PIN não configurado inicialmente', statusBefore.configured === false);

    const badPin = await api('/api/security/pin', { method: 'PUT', body: JSON.stringify({ pin: 'abcd' }) }, admin!);
    check('PIN não numérico rejeitado (400)', badPin.status === 400, String(badPin.status));

    const setPin = await api('/api/security/pin', { method: 'PUT', body: JSON.stringify({ pin: '1234' }) }, admin!);
    check('PIN configurado', setPin.status === 200, String(setPin.status));

    const statusAfter = await unwrap<{ configured: boolean }>(await api('/api/security/pin/status', {}, admin!));
    check('PIN configurado agora aparece no status', statusAfter.configured === true);

    // o PDV lê `ok` nos dois casos: certo e errado precisam vir em data.ok
    const verifyWrong = (await (await api('/api/security/pin/verify', { method: 'POST', body: JSON.stringify({ pin: '0000' }) }, admin!)).json()) as { success: boolean; data?: { ok: boolean } };
    check('PIN errado → ok:false', verifyWrong.success === true && verifyWrong.data?.ok === false);

    const verifyRight = await api('/api/security/pin/verify', { method: 'POST', body: JSON.stringify({ pin: '1234' }) }, admin!);
    check('PIN correto → ok:true', verifyRight.status === 200 && (await verifyRight.json() as { data?: { ok: boolean } }).data?.ok === true);

    await api('/api/users', { method: 'POST', body: JSON.stringify({ username: 'op3c', name: 'op3c', password: 'Teste1234', roleSlug: 'operador' }) }, admin!);
    const op = await loginAs('op3c', 'Teste1234');
    check('operador sem permissão não define PIN (403)', (await api('/api/security/pin', { method: 'PUT', body: JSON.stringify({ pin: '5555' }) }, op!)).status === 403);
    // qualquer usuário logado pode TENTAR verificar (é ele quem digita o PIN do gerente)
    const verifyAsOp = await api('/api/security/pin/verify', { method: 'POST', body: JSON.stringify({ pin: '1234' }) }, op!);
    check('operador pode tentar verificar o PIN (correto → true)', verifyAsOp.status === 200 && (await verifyAsOp.json() as { data?: { ok: boolean } }).data?.ok === true);

    // ---------- Relatório completo de fechamento de caixa ----------
    const prod = await unwrap<{ id: number }>(await api('/api/commercial/products', { method: 'POST', body: JSON.stringify({ name: 'Produto Caixa', priceCents: 2000 }) }, admin!));
    const cust = await unwrap<{ id: number }>(await api('/api/commercial/customers', { method: 'POST', body: JSON.stringify({ name: 'Cliente Caixa' }) }, admin!));

    const openReg = await api('/api/finance/cash/open', { method: 'POST', body: JSON.stringify({ openingCents: 5000 }) }, admin!);
    check('caixa aberto', openReg.status === 201, String(openReg.status));
    const openBodyId = await unwrap<number>(openReg);

    const saleDinheiro = await api('/api/store/sales', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 2 }], paymentMethod: 'dinheiro', customerId: cust.id }),
    }, admin!);
    check('venda 1 (dinheiro)', saleDinheiro.status === 201, String(saleDinheiro.status));

    const salePix = await api('/api/store/sales', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 3 }], paymentMethod: 'pix' }),
    }, admin!);
    check('venda 2 (pix)', salePix.status === 201, String(salePix.status));

    const closeReg = await api('/api/finance/cash/close', { method: 'POST', body: JSON.stringify({ countedCents: 15000 }) }, admin!);
    check('caixa fechado', closeReg.status === 200, String(closeReg.status));
    const closeBody = await unwrap<{ id: number }>(closeReg);
    check('resposta do fechamento inclui o id do caixa', closeBody.id === openBodyId, JSON.stringify(closeBody));
    const editNegativo = await api(`/api/finance/cash/${openBodyId}`, {
      method: 'PUT', body: JSON.stringify({ countedCents: -100 }),
    }, admin!);
    check('edição de caixa recusa valor contado negativo', editNegativo.status === 400, String(editNegativo.status));

    const report = await unwrap<{
      totals: { vendas: number; total_cents: number };
      byPayment: { payment_method: string; total_cents: number }[];
      sales: { id: number }[];
    }>(await api(`/api/store/reports/cash-register/${openBodyId}`, {}, admin!));
    check('relatório: 2 vendas', report.totals.vendas === 2, String(report.totals.vendas));
    check('relatório: total 10000 centavos (4000+6000)', report.totals.total_cents === 10000, String(report.totals.total_cents));
    check('relatório: 2 formas de pagamento distintas', report.byPayment.length === 2, JSON.stringify(report.byPayment));
    check('relatório: lista as 2 vendas individualmente', report.sales.length === 2, String(report.sales.length));

    const printPage = await api(`/app/finance/caixa/${openBodyId}/relatorio`, {}, admin!);
    const printHtml = await printPage.text();
    check('página de impressão do relatório renderiza (200)', printPage.status === 200, String(printPage.status));
    check('relatório impresso menciona o total e o cliente', printHtml.includes('Cliente Caixa') && printHtml.includes('100,00'));

    // O período do topo do Caixa filtra de verdade o histórico e os movimentos.
    const hoje = new Date();
    const hojeIso = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    const historicoHoje = await unwrap<{ id: number }[]>(
      await api(`/api/finance/cash/history?from=${hojeIso}&to=${hojeIso}`, {}, admin!));
    check('período do caixa inclui o turno de hoje', historicoHoje.some((r) => r.id === openBodyId), String(historicoHoje.length));
    const historicoAntigo = await unwrap<{ id: number }[]>(
      await api('/api/finance/cash/history?from=1990-01-01&to=1990-12-31', {}, admin!));
    check('período do caixa exclui turno fora do intervalo', !historicoAntigo.some((r) => r.id === openBodyId), String(historicoAntigo.length));
    const movimentosHoje = await unwrap<{ id: number }[]>(
      await api(`/api/finance/cash/movements?registerId=${openBodyId}&from=${hojeIso}&to=${hojeIso}`, {}, admin!));
    check('movimentos respeitam o período', movimentosHoje.length >= 2, String(movimentosHoje.length));

    // ---------- Exportações para o contador ----------
    const ledger = await api('/api/finance/cash/movements/export.csv', {}, admin!);
    const ledgerCsv = await ledger.text();
    check('livro caixa exporta CSV', ledger.status === 200 && ledgerCsv.includes('Direção'), String(ledger.status));
    check('livro caixa inclui movimento de venda', ledgerCsv.includes('venda'));

    const pay = await api('/api/finance/payables', { method: 'POST', body: JSON.stringify({
      description: 'Conta do contador', amountCents: 12345, dueDate: '2026-01-10', installments: 1,
    }) }, admin!);
    check('conta a pagar criada para export', pay.status === 201, String(pay.status));

    const payExport = await api('/api/finance/payables/export.csv?from=2026-01-01&to=2026-12-31', {}, admin!);
    const payCsv = await payExport.text();
    check('contas a pagar exportam CSV', payExport.status === 200 && payCsv.includes('Conta do contador'), String(payExport.status));
    check('CSV de contas tem colunas de aging', payCsv.includes('Dias em atraso') && payCsv.includes('Faixa'));

    const aging = await unwrap<{ buckets: { key: string; count: number }[]; total: { count: number } }>(
      await api('/api/finance/payables/aging', {}, admin!),
    );
    check('aging retorna 5 faixas', Array.isArray(aging.buckets) && aging.buckets.length === 5);
    check('aging conta a conta aberta', aging.total.count >= 1, String(aging.total.count));

    // auditoria cobre PIN
    const actions = new Set((db.prepare('SELECT DISTINCT action FROM audit_logs').all() as { action: string }[]).map((a) => a.action));
    check('auditoria registra PIN definido/confirmado/inválido', actions.has('pin_definido') && actions.has('pin_confirmado') && actions.has('pin_invalido'));
  } finally {
    server.close();
    closeDb();
  }

  console.log(failures === 0 ? '\nFase 3c: TODOS OS TESTES PASSARAM' : `\n${failures} falha(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
