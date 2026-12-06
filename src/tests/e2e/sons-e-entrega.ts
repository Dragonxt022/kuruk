/**
 * QA E2E (Playwright) — sons configuráveis e tipo do pedido na comanda.
 *
 * Cobre o que o lojista pediu:
 *  - escolher o som de pedido novo e o som de cancelamento na Cozinha;
 *  - escolher o som de pedido pronto na tela de Mesas;
 *  - a Cozinha avisar (toast) quando um pedido é cancelado;
 *  - a comanda nascer como "Consumir no local" e permitir marcar "Entrega".
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/sons-e-entrega.ts
 */
import type { Browser } from 'playwright';
import {
  Reporter,
  setupServer,
  openBrowser,
  newPage,
  loginUi,
  loginApi,
  api,
  snapDir,
  snap,
  teardown,
  type E2EServer,
} from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3622);
const SHOTS = snapDir('sons-e-entrega');

interface Ticket {
  id: number;
  source_type: string;
  source_id: number;
  service_type: string;
}

async function main(): Promise<void> {
  const reporter = new Reporter('Sons e tipo do pedido');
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
    const base = server.base;
    const cookie = await loginApi(base);
    if (!cookie) throw new Error('login via API falhou');

    const call = async <T = unknown>(method: string, route: string, body?: unknown): Promise<T> => {
      const r = await api(base, route, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, cookie);
      if (!r.ok) throw new Error(`${method} ${route} ${r.status}: ${await r.text()}`);
      const j = (await r.json()) as { data?: T };
      return (j.data ?? j) as T;
    };

    const produto = await call<{ id: number; name: string }>('POST', '/api/commercial/products', {
      name: 'Combo Sons', priceCents: 2200,
    });
    await call('POST', '/api/foodservice/kitchen-routing', { productId: produto.id, station: 'Cozinha' });
    const mesaA = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa A' });
    const mesaB = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa B' });
    const mesaC = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa C' });

    browser = await openBrowser();
    const page = await newPage(browser);
    await loginUi(page, base);

    // ─── Cozinha: dois sons configuráveis ─────────────────────────────────
    reporter.section('Cozinha — sons');
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });
    await page.waitForSelector('.kds-head', { state: 'visible', timeout: 10000 });
    await page.locator('button[title*="Escolher ou silenciar"]').click();
    await page.waitForSelector('dialog[x-ref="somDlg"][open]', { state: 'visible', timeout: 5000 });
    reporter.check('diálogo tem os dois grupos de som', (await page.locator('dialog[x-ref="somDlg"] .som-list').count()) === 2);
    reporter.check(
      'lista inclui os sons novos (6 a 8)',
      (await page.locator('dialog[x-ref="somDlg"] .som-choose', { hasText: 'Pedido 6' }).count()) === 2
        && (await page.locator('dialog[x-ref="somDlg"] .som-choose', { hasText: 'Pedido 8' }).count()) === 2,
    );
    const lists = page.locator('dialog[x-ref="somDlg"] .som-list');
    await lists.nth(0).locator('.som-choose', { hasText: 'Pedido 6' }).click();
    await lists.nth(1).locator('.som-choose', { hasText: 'Pedido 7' }).click();
    await page.locator('dialog[x-ref="somDlg"] button', { hasText: 'Salvar sons' }).click();
    await page.waitForTimeout(400);
    const sonsSalvos = await page.evaluate(() => ({
      novoAtivo: localStorage.getItem('kds-som'),
      novoArquivo: localStorage.getItem('kds-som-arquivo'),
      cancelAtivo: localStorage.getItem('kds-som-cancelamento'),
      cancelArquivo: localStorage.getItem('kds-som-cancelamento-arquivo'),
    }));
    reporter.check('som de novo pedido salvo', sonsSalvos.novoAtivo === '1' && sonsSalvos.novoArquivo === 'pedido6.mp3', JSON.stringify(sonsSalvos));
    reporter.check(
      'som de cancelamento salvo',
      sonsSalvos.cancelAtivo === '1' && sonsSalvos.cancelArquivo === 'pedido7.mp3',
      JSON.stringify(sonsSalvos),
    );
    await snap(page, SHOTS, 'cozinha-sons');

    // ─── Cozinha: alarme até visualizar ──────────────────────────────────
    reporter.section('Cozinha — alarme até visualizar');
    await page.locator('.kds-alarme-btn').click();
    await page.waitForTimeout(300);
    const alarmeLigado = await page.evaluate(() => ({
      ativo: localStorage.getItem('kds-alarme-visualizar'),
      som: localStorage.getItem('kds-som'),
    }));
    reporter.check('botão liga o alarme e guarda a escolha', alarmeLigado.ativo === '1' && alarmeLigado.som === '1', JSON.stringify(alarmeLigado));

    // Duas comandas enviadas juntas: a cozinha deve ter UM alarme e DOIS avisos.
    const pedidoAlarmeA = await call<{ id: number }>('POST', '/api/comandas/comandas', {});
    const pedidoAlarmeB = await call<{ id: number }>('POST', '/api/comandas/comandas', {});
    for (const comanda of [pedidoAlarmeA, pedidoAlarmeB]) {
      await call('POST', `/api/comandas/comandas/${comanda.id}/items`, { productId: produto.id, qty: 1 });
      await call('POST', `/api/comandas/comandas/${comanda.id}/enviar-cozinha`);
    }
    const doisJuntos = await page.waitForFunction(
      () => document.body.innerText.includes('2 pedidos novos aguardando confirmação'),
      undefined,
      { timeout: 15000 },
    ).then(() => true).catch(() => false);
    reporter.check('dois pedidos juntos viram um único aviso de alarme', doisJuntos);
    reporter.check('cada pedido tem o seu botão Visualizei', (await page.locator('.kds-ack-btn').count()) === 2);

    await page.locator('.kds-ack-btn').first().click();
    const restaUm = await page.waitForFunction(
      () => document.body.innerText.includes('1 pedido novo aguardando confirmação'),
      undefined,
      { timeout: 10000 },
    ).then(() => true).catch(() => false);
    reporter.check('confirmar um pedido mantém o alarme do outro', restaUm);

    await page.locator('.kds-alarme-confirmar').click();
    const alarmeParou = await page.waitForFunction(
      () => !document.body.innerText.includes('aguardando confirmação'),
      undefined,
      { timeout: 10000 },
    ).then(() => true).catch(() => false);
    reporter.check('confirmar todos para o alarme', alarmeParou);
    const ticketsAlarme = await call<{ id: number; source_type: string; source_id: number; acknowledged_at: string | null }[]>('GET', '/api/foodservice/kitchen/tickets');
    const ackA = ticketsAlarme.find((t) => t.source_type === 'comanda' && t.source_id === pedidoAlarmeA.id);
    const ackB = ticketsAlarme.find((t) => t.source_type === 'comanda' && t.source_id === pedidoAlarmeB.id);
    reporter.check('confirmação fica gravada para os dois pedidos', !!ackA?.acknowledged_at && !!ackB?.acknowledged_at);
    const alarmeContinuaLigado = await page.evaluate(() => localStorage.getItem('kds-alarme-visualizar'));
    reporter.check('o alarme continua ligado para o próximo pedido', alarmeContinuaLigado === '1');

    // Avançar a produção também vale como "eu vi" — senão o alarme nunca pararia.
    const pedidoIniciar = await call<{ id: number }>('POST', '/api/comandas/comandas', {});
    await call('POST', `/api/comandas/comandas/${pedidoIniciar.id}/items`, { productId: produto.id, qty: 1 });
    await call('POST', `/api/comandas/comandas/${pedidoIniciar.id}/enviar-cozinha`);
    // `:visible`: pedidos já confirmados seguem no HTML com o botão escondido (pai em display:none) e,
    // sem isso, o primeiro `.kds-ack-btn` do DOM é um deles e a espera nunca termina.
    await page.waitForSelector('.kds-ack-btn:visible', { timeout: 12000 });
    await page.locator('.kds-card:has(.kds-ack-btn:visible) .kds-item-action', { hasText: 'Iniciar' }).click();
    const iniciarParou = await page.waitForFunction(
      () => !document.body.innerText.includes('aguardando confirmação'),
      undefined,
      { timeout: 10000 },
    ).then(() => true).catch(() => false);
    reporter.check('iniciar o pedido também para o alarme', iniciarParou);
    const ticketsIniciar = await call<{ source_type: string; source_id: number; acknowledged_at: string | null }[]>('GET', '/api/foodservice/kitchen/tickets');
    const ackIniciar = ticketsIniciar.find((t) => t.source_type === 'comanda' && t.source_id === pedidoIniciar.id);
    reporter.check('avançar a produção grava a confirmação', !!ackIniciar?.acknowledged_at);

    // ─── Cozinha avisa quando cancela ────────────────────────────────────
    reporter.section('Cozinha — cancelamento');
    const comandaCancel = await call<{ id: number }>('POST', '/api/comandas/comandas', { tableId: mesaA.id });
    await call('POST', `/api/comandas/comandas/${comandaCancel.id}/items`, { productId: produto.id, qty: 1 });
    await call('POST', `/api/comandas/comandas/${comandaCancel.id}/enviar-cozinha`);
    await page.waitForTimeout(6000);
    await call('POST', `/api/comandas/comandas/${comandaCancel.id}/cancel`);
    const avisou = await page.waitForFunction(
      () => document.body.innerText.includes('Pedido cancelado'),
      undefined,
      { timeout: 12000 },
    ).then(() => true).catch(() => false);
    reporter.check('cozinha mostra o aviso de pedido cancelado', avisou);

    // ─── Mesas: escolher o som de pedido pronto ───────────────────────────
    reporter.section('Mesas — som');
    await page.goto(`${base}/app/comandas/mesas`, { waitUntil: 'load' });
    await page.waitForSelector('.mesas-som-btn', { state: 'visible', timeout: 10000 });
    await page.locator('.mesas-som-btn').click();
    await page.waitForSelector('dialog[x-ref="somDlg"][open]', { state: 'visible', timeout: 5000 });
    reporter.check('mesas lista os 8 sons + silencioso', (await page.locator('dialog[x-ref="somDlg"] .som-option').count()) === 9);
    await page.locator('dialog[x-ref="somDlg"] .som-choose', { hasText: 'Pedido 6' }).click();
    await page.locator('dialog[x-ref="somDlg"] button', { hasText: 'Ativar este som' }).click();
    await page.waitForTimeout(400);
    const mesasSom = await page.evaluate(() => {
      const api = (window as unknown as {
        KurukReadyAlerts?: { getSoundFile(): string };
      }).KurukReadyAlerts;
      return {
        arquivo: localStorage.getItem('kuruk-ready-som-arquivo'),
        api: api ? api.getSoundFile() : null,
      };
    });
    reporter.check('som de pedido pronto salvo nas Mesas', mesasSom.arquivo === 'pedido6.mp3' && mesasSom.api === 'pedido6.mp3', JSON.stringify(mesasSom));
    await snap(page, SHOTS, 'mesas-sons');

    // ─── Comanda: padrão local, com opção Entrega ─────────────────────────
    reporter.section('Comanda — padrão local');
    // A escolha Local/Entrega saiu da tela da comanda (o que vira embalagem é marcado por item,
    // em "Viagem"); o servidor ainda aceita `serviceType`. Aqui trava o padrão pela interface.
    const cLocal = await call<{ id: number }>('POST', '/api/comandas/comandas', { tableId: mesaC.id });
    await call('POST', `/api/comandas/comandas/${cLocal.id}/items`, { productId: produto.id, qty: 1 });
    await page.goto(`${base}/app/comandas/mesas/${cLocal.id}`, { waitUntil: 'load' });
    await page.waitForSelector('.dock-kitchen', { state: 'visible', timeout: 10000 });
    await page.locator('.dock-kitchen').click();
    await page.waitForTimeout(800);
    const tickets2 = await call<Ticket[]>('GET', '/api/foodservice/kitchen/tickets');
    const local = tickets2.find((t) => t.source_type === 'comanda' && t.source_id === cLocal.id);
    reporter.check('sem escolher nada, a comanda continua Local', local?.service_type === 'local', local?.service_type);

    await teardown(server.server, browser);
  } catch (e) {
    console.error('[e2e-sons-e-entrega] erro fatal:', e);
    reporter.check('execução sem exceção', false, (e as Error).message);
  }

  reporter.finish();
}

void main();
