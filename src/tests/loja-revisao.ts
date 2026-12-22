/**
 * Teste da revisão do módulo Loja: preço travado na conversão de orçamento, validade pela
 * data local, devolução que abate o carnê e respeita como a venda foi paga, estorno de
 * pontos na devolução, cliente único na venda, estorno pelo extrato no cancelamento e
 * etiqueta com o preço do caixa.
 */
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { createServer } from '../core/server';
import { closeDb, getSqlite } from '../core/database/connection';
import { todayLocalIso } from '../shared/datetime';
import { activateTestLicense } from './resetTestDb';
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

async function loginAs(u: string, p: string): Promise<string | null> {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
  if (!r.ok) return null;
  const m = (r.headers.get('set-cookie') ?? '').match(/kuruk_session=([^;]+)/);
  return m ? `kuruk_session=${m[1]}` : null;
}

async function main() {
  migrateUp();
  runSeeds();
  activateTestLicense();
  const { app } = await createServer();
  const server = app.listen(PORT);
  const db = getSqlite();

  try {
    const admin = (await loginAs('admin', 'admin'))!;
    check('login admin', !!admin);
    await api('/api/finance/cash/open', { method: 'POST', body: JSON.stringify({ openingCents: 100000 }) }, admin);
    db.prepare("UPDATE payment_methods SET active = 1 WHERE type IN ('credito_loja', 'fidelidade')").run();

    const mkProduct = async (name: string, priceCents: number) => unwrap<{ id: number }>(
      await api('/api/commercial/products', {
        method: 'POST', body: JSON.stringify({ name, priceCents, trackStock: true, initialStock: 100 }),
      }, admin));
    const prod = await mkProduct('Produto Revisão Loja', 1000);
    const extra = await mkProduct('Produto Extra Revisão', 500);
    const mkCustomer = async (name: string) => unwrap<{ id: number }>(
      await api('/api/commercial/customers', { method: 'POST', body: JSON.stringify({ name }) }, admin));
    const custA = await mkCustomer('Cliente A Revisão');
    const custB = await mkCustomer('Cliente B Revisão');

    const methods = await unwrap<{ id: number; type: string }[]>(await api('/api/store/payment-methods', {}, admin));
    const byType = (t: string) => methods.find((m) => m.type === t)!.id;
    const pix = byType('pix');
    const prazo = byType('prazo');
    const credito = byType('credito_loja');

    const sale = async (body: unknown, cookie = admin) => api('/api/store/sales', { method: 'POST', body: JSON.stringify(body) }, cookie);
    const ret = async (saleId: number, body: unknown) =>
      api(`/api/store/sales/${saleId}/return`, { method: 'POST', body: JSON.stringify(body) }, admin);
    const balance = (customerId: number) => db.prepare(
      'SELECT store_credit_cents AS credit, loyalty_points AS points FROM customers WHERE id = ?',
    ).get(customerId) as { credit: number; points: number };

    /* ---------- 1. Conversão de orçamento não aceita preço de quem não pode dar desconto ---------- */
    await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username: 'vend_rev', name: 'Vendedor Revisão', password: 'Teste1234', roleSlug: 'vendedor' }),
    }, admin);
    const vendedor = (await loginAs('vend_rev', 'Teste1234'))!;
    check('login vendedor (sem permissão de desconto)', !!vendedor);

    const quote = await unwrap<{ id: number; totalCents: number }>(await api('/api/store/quotes', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 1 }] }),
    }, admin));
    const cheap = await api(`/api/store/quotes/${quote.id}/convert`, {
      method: 'POST',
      body: JSON.stringify({ items: [{ productId: prod.id, qty: 1, unitPriceCents: 1 }], payments: [{ methodId: pix, amountCents: 1 }] }),
    }, vendedor);
    check('vendedor não converte orçamento com preço de R$ 0,01', cheap.status === 400, String(cheap.status));
    const fair = await api(`/api/store/quotes/${quote.id}/convert`, {
      method: 'POST',
      body: JSON.stringify({
        items: [{ productId: prod.id, qty: 1, unitPriceCents: 1 }, { productId: extra.id, qty: 1, unitPriceCents: 1 }],
        payments: [{ methodId: pix, amountCents: 1500 }],
      }),
    }, vendedor);
    const fairBody = await unwrap<{ totalCents: number }>(fair);
    check('conversão do vendedor cobra o preço cotado e o de catálogo no item novo', fairBody.totalCents === 1500, String(fairBody.totalCents));

    const quote2 = await unwrap<{ id: number }>(await api('/api/store/quotes', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 1 }] }),
    }, admin));
    const adminOverride = await unwrap<{ totalCents: number }>(await api(`/api/store/quotes/${quote2.id}/convert`, {
      method: 'POST',
      body: JSON.stringify({ items: [{ productId: prod.id, qty: 1, unitPriceCents: 800 }], payments: [{ methodId: pix, amountCents: 800 }] }),
    }, admin));
    check('quem pode dar desconto ainda ajusta o preço na conversão', adminOverride.totalCents === 800, String(adminOverride.totalCents));

    /* ---------- 2. Validade do orçamento pela data local ---------- */
    const today = todayLocalIso();
    const quoteToday = await unwrap<{ id: number }>(await api('/api/store/quotes', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 1 }], validUntil: today }),
    }, admin));
    const convToday = await api(`/api/store/quotes/${quoteToday.id}/convert`, {
      method: 'POST', body: JSON.stringify({ payments: [{ methodId: pix, amountCents: 1000 }] }),
    }, admin);
    check('orçamento válido até hoje (data local) converte', convToday.status === 201, String(convToday.status));
    const y = new Date(); y.setDate(y.getDate() - 1);
    const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    const quoteOld = await unwrap<{ id: number }>(await api('/api/store/quotes', {
      method: 'POST', body: JSON.stringify({ items: [{ productId: prod.id, qty: 1 }], validUntil: yesterday }),
    }, admin));
    const convOld = await api(`/api/store/quotes/${quoteOld.id}/convert`, {
      method: 'POST', body: JSON.stringify({ payments: [{ methodId: pix, amountCents: 1000 }] }),
    }, admin);
    check('orçamento vencido ontem é recusado', convOld.status === 400, String(convOld.status));

    /* ---------- 3. Devolução de venda no carnê abate a dívida, não tira dinheiro do caixa ---------- */
    const onCredit = await unwrap<{ id: number }>(await sale({
      items: [{ productId: prod.id, qty: 2 }], customerId: custA.id,
      payments: [{ methodId: prazo, amountCents: 2000, customerId: custA.id, installments: { count: 2, firstDueDate: '2027-02-01' } }],
    }));
    const cashOut = () => (db.prepare(
      "SELECT COUNT(*) AS n FROM cash_movements WHERE ref_entity = 'sale_return' AND type = 'pagamento'",
    ).get() as { n: number }).n;
    const cashOutBefore = cashOut();
    // Pedir "dinheiro" numa venda a prazo não paga só abate o carnê: nada sai da gaveta.
    const debtReturn = await unwrap<{ debtReducedCents: number; refundCents: number }>(
      await ret(onCredit.id, { items: [{ productId: prod.id, qty: 1 }], refundMethod: 'dinheiro' }));
    check('devolução abate R$ 10 das parcelas e não devolve dinheiro',
      debtReturn.debtReducedCents === 1000 && debtReturn.refundCents === 0, JSON.stringify(debtReturn));
    check('nenhuma saída de caixa pela devolução no carnê', cashOut() === cashOutBefore, String(cashOut() - cashOutBefore));
    const open = db.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS n FROM receivables WHERE sale_id = ? AND status = 'aberta'",
    ).get(onCredit.id) as { total: number; n: number };
    check('resta R$ 10 em uma parcela', open.total === 1000 && open.n === 1, JSON.stringify(open));
    const carne = await (await api(`/app/store/vendas/${onCredit.id}/carne`, {}, admin)).text();
    check('carnê não imprime a parcela abatida', (carne.match(/class="slip"/g) ?? []).length === 1);

    // Metade no Pix, metade no carnê: devolver tudo abate o carnê e devolve só o Pix.
    const mixed = await unwrap<{ id: number }>(await sale({
      items: [{ productId: prod.id, qty: 2 }], customerId: custA.id,
      payments: [{ methodId: pix, amountCents: 1000 }, { methodId: prazo, amountCents: 1000, customerId: custA.id }],
    }));
    const mixedReturn = await unwrap<{ debtReducedCents: number; refundCents: number }>(
      await ret(mixed.id, { items: [{ productId: prod.id, qty: 2 }], refundMethod: 'dinheiro' }));
    check('venda mista: abate o carnê e devolve só o que foi pago',
      mixedReturn.debtReducedCents === 1000 && mixedReturn.refundCents === 1000, JSON.stringify(mixedReturn));

    // Paga com crédito de troca: volta como crédito, nunca em dinheiro.
    await api(`/api/commercial/customers/${custA.id}/credit`, { method: 'POST', body: JSON.stringify({ amountCents: 1000 }) }, admin);
    const paidWithCredit = await unwrap<{ id: number }>(await sale({
      items: [{ productId: prod.id, qty: 1 }], customerId: custA.id,
      payments: [{ methodId: credito, amountCents: 1000, customerId: custA.id }],
    }));
    const creditToCash = await ret(paidWithCredit.id, { items: [{ productId: prod.id, qty: 1 }], refundMethod: 'dinheiro' });
    check('venda paga com crédito de troca não devolve dinheiro', creditToCash.status === 400, String(creditToCash.status));
    const creditBefore = balance(custA.id).credit;
    const creditToCredit = await ret(paidWithCredit.id, { items: [{ productId: prod.id, qty: 1 }], refundMethod: 'credito_loja' });
    check('…mas devolve como crédito de troca', creditToCredit.status === 201 && balance(custA.id).credit === creditBefore + 1000,
      `${creditToCredit.status} ${balance(custA.id).credit - creditBefore}`);

    // Venda comum no Pix continua devolvendo em dinheiro.
    const plain = await unwrap<{ id: number }>(await sale({ items: [{ productId: prod.id, qty: 1 }], payments: [{ methodId: pix, amountCents: 1000 }] }));
    const plainReturn = await ret(plain.id, { items: [{ productId: prod.id, qty: 1 }], refundMethod: 'dinheiro' });
    check('venda paga no Pix devolve em dinheiro', plainReturn.status === 201, String(plainReturn.status));

    /* ---------- 4. Devolução estorna os pontos ganhos ---------- */
    for (const [k, v] of [['fidelidade.ativo', '1'], ['fidelidade.pontos_por_real', '1']]) {
      await api(`/api/settings/${k}`, { method: 'PUT', body: JSON.stringify({ value: v }) }, admin);
    }
    const pointsBefore = balance(custB.id).points;
    const loyal = await unwrap<{ id: number }>(await sale({
      items: [{ productId: prod.id, qty: 3 }], customerId: custB.id, payments: [{ methodId: pix, amountCents: 3000 }],
    }));
    check('venda gera 30 pontos', balance(custB.id).points === pointsBefore + 30, String(balance(custB.id).points - pointsBefore));
    await ret(loyal.id, { items: [{ productId: prod.id, qty: 1 }], refundMethod: 'dinheiro' });
    check('devolver 1 de 3 tira 10 pontos', balance(custB.id).points === pointsBefore + 20, String(balance(custB.id).points - pointsBefore));
    await ret(loyal.id, { items: [{ productId: prod.id, qty: 2 }], refundMethod: 'dinheiro' });
    check('devolver o resto tira todos os pontos', balance(custB.id).points === pointsBefore, String(balance(custB.id).points - pointsBefore));

    /* ---------- 5. Cliente único na venda e estorno pelo extrato ---------- */
    await api(`/api/commercial/customers/${custB.id}/credit`, { method: 'POST', body: JSON.stringify({ amountCents: 1000 }) }, admin);
    const twoCustomers = await sale({
      items: [{ productId: prod.id, qty: 1 }], customerId: custA.id,
      payments: [{ methodId: credito, amountCents: 1000, customerId: custB.id }],
    });
    check('venda com clientes diferentes é recusada', twoCustomers.status === 400, String(twoCustomers.status));

    const creditB = balance(custB.id).credit;
    const legacy = await unwrap<{ id: number }>(await sale({
      items: [{ productId: prod.id, qty: 1 }], payments: [{ methodId: credito, amountCents: 1000, customerId: custB.id }],
    }));
    check('crédito do cliente B foi usado', balance(custB.id).credit === creditB - 1000);
    // Venda antiga gravada sem cliente: o estorno precisa achar o dono pelo extrato.
    db.prepare('UPDATE sales SET customer_id = NULL WHERE id = ?').run(legacy.id);
    const cancel = await api(`/api/store/sales/${legacy.id}/cancel`, { method: 'POST' }, admin);
    check('cancelamento volta o crédito para quem pagou', cancel.status === 200 && balance(custB.id).credit === creditB,
      `${cancel.status} ${balance(custB.id).credit - creditB}`);

    /* ---------- 6. Etiqueta com o preço do caixa ---------- */
    db.prepare("UPDATE capabilities SET enabled = 1 WHERE key = 'labels.generator'").run();
    const list = await unwrap<{ id: number }>(await api('/api/commercial/price-lists', {
      method: 'POST', body: JSON.stringify({ name: 'Padrão Revisão', isDefault: true }),
    }, admin));
    await api(`/api/commercial/price-lists/${list.id}/items`, {
      method: 'PUT', body: JSON.stringify({ items: [{ productId: extra.id, minQty: 1, unitPriceCents: 450 }] }),
    }, admin);
    const sheets = await unwrap<{ id: number }[]>(await api('/api/labels/sheets', {}, admin));
    const payload = { items: [{ id: extra.id, qty: 1 }], sheetId: sheets[0].id, symbology: 'ean13', fields: { name: true, price: true } };
    const html = await (await api('/app/labels/imprimir', { method: 'POST', body: JSON.stringify({ payload: JSON.stringify(payload) }) }, admin)).text();
    check('etiqueta mostra o preço da tabela padrão (R$ 4,50)', html.includes('R$ 4,50') && !html.includes('R$ 5,00'));
  } finally {
    server.close();
    closeDb();
  }

  console.log(failures === 0 ? '\nRevisão da Loja: TODOS OS TESTES PASSARAM' : `\n${failures} falha(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
