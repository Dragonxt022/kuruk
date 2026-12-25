/**
 * Condicional (cliente leva peças para provar) e ativação automática de módulo liberado.
 *
 * Rode com: node scripts/test-isolated.js src/tests/condicional.ts
 */
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { getSqlite } from '../core/database/connection';
import { createServer } from '../core/server';
import { hasCapability } from '../core/capabilities/service';
import { activateReleasedModules } from '../core/license/moduleActivation';
import { saveVisibleModules, getVisibleModulesOverride } from '../core/config/businessProfile';
import { resetTestDb, activateTestLicense } from './resetTestDb';

const PORT = Number(process.env.KURUK_PORT ?? 3871);
const base = `http://localhost:${PORT}`;
let failures = 0;
let cookie = '';

function check(label: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

async function api(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const set = r.headers.get('set-cookie')?.match(/kuruk_session=[^;]+/);
  if (set) cookie = set[0];
  const text = await r.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- respostas de várias rotas
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* página HTML */ }
  return { status: r.status, body: json?.data ?? json, text };
}

async function main(): Promise<void> {
  resetTestDb();
  migrateUp();
  runSeeds();
  activateTestLicense();
  const { app } = await createServer();
  const server = app.listen(PORT);
  const db = getSqlite();

  try {
    await api('/api/auth/login', { username: 'admin', password: 'admin' });

    // ── Ativação automática ──
    check('sem lista no painel nada liga sozinho', !hasCapability('condicional.vendas'));
    check('recurso desligado barra a API', (await api('/api/condicional')).status === 403);
    saveVisibleModules(['commercial', 'finance', 'store']);
    const plano = ['commercial', 'finance', 'store', 'condicional', 'fiscal'];
    activateReleasedModules(plano);
    check('módulo liberado liga o recurso', hasCapability('condicional.vendas'));
    check('e marca o módulo no início', getVisibleModulesOverride()!.includes('condicional'));
    check('recurso beta continua desligado', !hasCapability('fiscal.nfce'));
    db.prepare("UPDATE capabilities SET enabled = 0 WHERE key = 'condicional.vendas'").run();
    activateReleasedModules(plano);
    check('o que o lojista desligou continua desligado', !hasCapability('condicional.vendas'));
    activateReleasedModules(['commercial', 'finance', 'store']);
    activateReleasedModules(plano);
    check('tirar e liberar de novo reativa', hasCapability('condicional.vendas'));

    // ── Condicional ──
    const customer = await api('/api/commercial/customers', { name: 'Maria Teste', phone: '11999990000' });
    const product = await api('/api/commercial/products', { name: 'Vestido', price_cents: 10000, track_stock: 1 });
    const customerId = customer.body.id as number;
    const productId = product.body.id as number;
    db.prepare('UPDATE products SET track_stock = 1, stock_qty = 10, price_cents = 10000 WHERE id = ?').run(productId);
    const stock = () => (db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(productId) as { stock_qty: number }).stock_qty;
    const sales = () => (db.prepare('SELECT COUNT(*) AS n FROM sales').get() as { n: number }).n;
    const novo = () => api('/api/condicional', { customerId, dueDate: '2027-01-10', items: [{ productId, qty: 3 }] });

    const first = await novo();
    check('registra a saída', first.status === 201, first.text.slice(0, 200));
    check('estoque sai na hora', stock() === 7, String(stock()));
    check('nada é vendido na saída', sales() === 0);
    check('comprovante abre', (await api(`/app/condicional/${first.body.id}/imprimir`)).text.includes('Maria Teste'));
    check('tela de condicionais abre', (await api('/app/condicional')).status === 200);
    const pdv = await api('/app/store/pdv');
    check('PDV mostra o botão', pdv.status === 200 && pdv.text.includes('openCondicional()'));

    check('devolveu tudo', (await api(`/api/condicional/${first.body.id}/devolver`, {})).status === 200);
    check('estoque volta', stock() === 10, String(stock()));
    check('não devolve duas vezes', (await api(`/api/condicional/${first.body.id}/devolver`, {})).status === 400);

    const second = await novo();
    const acerto = () => api(`/api/condicional/${second.body.id}/acerto`, {
      items: [{ productId, qty: 1 }], paymentMethod: 'dinheiro',
    });
    const semCaixa = await acerto();
    check('acerto sem caixa é recusado', semCaixa.status === 400, semCaixa.text);
    check('e nada muda no estoque', stock() === 7, String(stock()));
    await api('/api/finance/cash/open', { openingCents: 0 });
    // Preço muda depois da saída: vale o combinado.
    db.prepare('UPDATE products SET price_cents = 99900 WHERE id = ?').run(productId);
    const pago = await acerto();
    check('acerto vira venda', pago.status === 201, pago.text.slice(0, 200));
    check('pelo preço da saída', pago.body?.totalCents === 10000, String(pago.body?.totalCents));
    check('só o que ficou sai do estoque', stock() === 9, String(stock()));
    const detail = await api(`/api/condicional/${second.body.id}`);
    check('condicional encerrada', detail.body.status === 'finalizado' && detail.body.items[0].kept_qty === 1);
    check('não cobra duas vezes', (await acerto()).status === 400 && sales() === 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  console.log(failures === 0 ? '\nCondicional: TODOS OS TESTES PASSARAM' : `\n${failures} falha(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
