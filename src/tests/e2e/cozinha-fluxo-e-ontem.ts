/**
 * QA E2E (Playwright) — cozinha: pedido com 2+ itens, troca de mesa e pedidos de ontem.
 *
 * Uso: node scripts/test-isolated.js src/tests/e2e/cozinha-fluxo-e-ontem.ts
 */
import type { Browser } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import {
  Reporter, setupServer, openBrowser, newPage, loginUi, loginApi, api, snapDir, snap, teardown,
  type E2EServer,
} from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3615);
const SHOTS = snapDir('e2e-cozinha-fluxo');

async function main(): Promise<void> {
  const reporter = new Reporter('Cozinha — fluxo, troca de mesa e ontem');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({
      port: PORT,
      capabilities: [
        { key: 'comandas.mesas', module: 'comandas' },
        { key: 'foodservice.cozinha', module: 'foodservice' },
      ],
    });
    const cookie = await loginApi(server.base);
    if (!cookie) throw new Error('login via API falhou');
    const base = server.base;
    const call = async <T = unknown>(method: string, route: string, body?: unknown): Promise<T> => {
      const r = await api(base, route, { method, ...(body ? { body: JSON.stringify(body) } : {}) }, cookie);
      if (!r.ok) throw new Error(`${method} ${route} ${r.status}: ${await r.text()}`);
      const j = (await r.json()) as { data?: T };
      return (j.data ?? j) as T;
    };
    const db = getSqlite();

    const m1 = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa 01' });
    const m2 = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa 02' });
    const m3 = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa 03' });
    const prato = await call<{ id: number }>('POST', '/api/commercial/products', { name: 'Prato feito', priceCents: 2600 });
    const suco = await call<{ id: number }>('POST', '/api/commercial/products', { name: 'Suco de laranja', priceCents: 900 });
    for (const p of [prato, suco]) await call('POST', '/api/foodservice/kitchen-routing', { productId: p.id });

    const abrir = async (mesaId: number) => {
      const c = await call<{ id: number }>('POST', '/api/comandas/comandas', { tableId: mesaId });
      await call('POST', `/api/comandas/comandas/${c.id}/items`, { productId: prato.id, qty: 1 });
      await call('POST', `/api/comandas/comandas/${c.id}/items`, { productId: suco.id, qty: 1 });
      await call('POST', `/api/comandas/comandas/${c.id}/enviar-cozinha`);
      return c.id;
    };
    const c1 = await abrir(m1.id);
    const cAntigo = await abrir(m3.id);
    db.prepare("UPDATE kitchen_tickets SET created_at = datetime('now','-1 day') WHERE source_id = ? AND source_type = 'comanda'").run(cAntigo);

    browser = await openBrowser();
    const page = await newPage(browser, { mobile: false });
    await loginUi(page, base);
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });

    reporter.section('Modal de pedidos de ontem');
    await page.waitForSelector('dialog.kds-ontem-dlg[open]', { state: 'visible', timeout: 10000 });
    reporter.check('modal aparece ao entrar com pedido de ontem em aberto', true);
    await snap(page, SHOTS, 'modal-ontem');
    await page.locator('dialog.kds-ontem-dlg button:has-text("Finalizar todos")').click();
    await page.waitForSelector('dialog.kds-ontem-dlg[open]', { state: 'detached', timeout: 8000 }).catch(() => undefined);
    await page.waitForFunction(() => !document.querySelector('dialog.kds-ontem-dlg[open]'), undefined, { timeout: 8000 });
    const restantes = (db.prepare("SELECT COUNT(*) c FROM kitchen_tickets WHERE status != 'entregue'").get() as { c: number }).c;
    reporter.check('só o pedido de hoje continua aberto', restantes === 1, String(restantes));

    reporter.section('Pedido com 2 itens: entregar um item não volta o pedido');
    await page.waitForSelector('.kds-card', { state: 'visible', timeout: 8000 });
    await page.locator('.kds-advance-ticket').first().click();            // Iniciar preparo
    await page.waitForSelector('.kds-col-preparo .kds-card', { timeout: 8000 });
    await page.locator('.kds-advance-ticket').first().click();            // Marcar pronto
    await page.waitForSelector('.kds-col-pronto .kds-card', { timeout: 8000 });
    reporter.check('pedido foi para Prontos', true);
    await snap(page, SHOTS, 'pronto');
    await page.locator('.kds-col-pronto .kds-item-action').first().click(); // Entregue (1 item)
    await page.waitForTimeout(1500);
    const emPronto = await page.locator('.kds-col-pronto .kds-card').count();
    reporter.check('após entregar 1 item o pedido continua em Prontos', emPronto === 1, String(emPronto));
    reporter.check('botão grande "Entregar pedido" continua visível',
      await page.locator('.kds-col-pronto .kds-advance-ticket').first().isVisible());
    await snap(page, SHOTS, 'um-item-entregue');

    reporter.section('Troca de mesa');
    const antes = await page.locator('.kds-col-pronto .kds-table-chip').first().innerText();
    await call('POST', `/api/comandas/comandas/${c1}/transfer`, { tableId: m2.id });
    await page.waitForFunction(
      () => /Mesa 2|Mesa 02/.test(document.querySelector('.kds-col-pronto .kds-table-chip')?.textContent ?? ''),
      undefined, { timeout: 12000 },
    );
    const depois = await page.locator('.kds-col-pronto .kds-table-chip').first().innerText();
    reporter.check('cartão da cozinha mostra a mesa nova', antes !== depois, `${antes} → ${depois}`);
    await snap(page, SHOTS, 'mesa-trocada');
  } catch (e) {
    reporter.check('execução sem exceção', false, e instanceof Error ? e.message : String(e));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}
main();
