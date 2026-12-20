/**
 * QA E2E (Playwright) — Tela de erro em português, inclusive com o caixa desligado.
 *
 * Endereço errado mostrava "Cannot GET ..." e, com o servidor fora, a tela de erro do
 * navegador. Cobre: 404, API 404 em JSON, queda em contexto seguro (service worker) e
 * queda em http:// na rede da loja (sem service worker, ver public/js/sem-conexao.js).
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/tela-de-erro.ts
 */
import { chromium, type Browser } from 'playwright';
import type { Server } from 'node:http';
import { Reporter, setupServer, newPage, loginUi, loginApi, api, snapDir, snap, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3648);
const SHOTS = snapDir('e2e-tela-de-erro');

async function main(): Promise<void> {
  const reporter = new Reporter('Tela de erro');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({ port: PORT, capabilities: [{ key: 'comandas.mesas', module: 'comandas' }] });
    const base = server.base;
    const http: Server = server.server;
    const desligar = () => new Promise<void>((ok) => { http.close(() => ok()); http.closeAllConnections(); });
    const ligar = () => new Promise<void>((ok) => { http.listen(PORT, ok); });
    // "loja.teste" aponta para este computador, mas o navegador o trata como rede comum.
    browser = await chromium.launch({ args: ['--host-resolver-rules=MAP loja.teste 127.0.0.1'] });

    reporter.section('Endereço que não existe');
    const page = await newPage(browser, { mobile: true });
    const erros: string[] = [];
    // Com o caixa desligado, o poll das telas falha de propósito.
    const anotar = (e: Error) => { if (!/Failed to fetch/.test(e.message)) erros.push(e.message); };
    page.on('pageerror', anotar);
    await loginUi(page, base);
    const r = await page.goto(`${base}/app/comandas/9`);
    const texto = await page.locator('.erro-tela').innerText();
    reporter.check('404 em português, sem código', r?.status() === 404 && texto.includes('Página não encontrada') && !/Cannot GET/.test(texto));
    await snap(page, SHOTS, 'nao-encontrada');
    await page.getByRole('link', { name: 'Ir para o início' }).click();
    await page.waitForURL(`${base}/`);
    reporter.check('botão leva ao início', true);
    const cookie = await loginApi(base);
    const semRota = await api(base, '/api/nao-existe', {}, cookie ?? undefined);
    reporter.check('API continua respondendo JSON', semRota.status === 404 && (semRota.headers.get('content-type') ?? '').includes('json'));

    reporter.section('Caixa desligado — endereço seguro');
    await page.goto(`${base}/app/comandas/mesas`, { waitUntil: 'load' });
    await page.evaluate(`navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller ||
      new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok)))`);
    await desligar();
    await page.reload().catch(() => null);
    await page.getByText('Sem conexão com o caixa').waitFor({ timeout: 8000 });
    reporter.check('recarregar sem o caixa mostra a tela guardada', page.url() === `${base}/app/comandas/mesas`);
    await snap(page, SHOTS, 'offline-celular');
    await ligar();
    await page.locator('.tables-grid, .mesas-head, main:not(.erro-tela)').first().waitFor({ state: 'attached', timeout: 15000 });
    reporter.check('volta sozinha para a mesma página', page.url() === `${base}/app/comandas/mesas` && (await page.locator('.erro-tela').count()) === 0);

    reporter.section('Caixa desligado — http:// no Wi-Fi da loja');
    const rede = `http://loja.teste:${PORT}`;
    const tab = await newPage(browser, { viewport: { width: 1024, height: 768 } });
    tab.on('pageerror', anotar);
    await loginUi(tab, rede);
    reporter.check('este endereço não tem service worker', (await tab.evaluate('window.isSecureContext')) === false);
    await tab.goto(`${rede}/app/comandas/mesas`, { waitUntil: 'networkidle' }).catch(() => null);
    await desligar();
    await tab.evaluate(`document.body.insertAdjacentHTML('beforeend', '<dialog id="m">modal</dialog>'); document.getElementById('m').showModal()`);
    await tab.evaluate(`fetch('/api/health').catch(() => 0)`); // o que o poll das telas já faz
    await tab.evaluate(`location.href = '/'`).catch(() => null);
    await tab.getByText('Sem conexão com o caixa').waitFor({ timeout: 8000 });
    const cobre = await tab.evaluate(`document.elementFromPoint(innerWidth / 2, 20).closest('.erro-tela') !== null && document.querySelector('.erro-tela').getBoundingClientRect().width >= innerWidth - 1`);
    reporter.check('mostra a tela por cima, mesmo com modal aberto', cobre === true);
    await snap(tab, SHOTS, 'offline-tablet-http');
    await tab.getByRole('button', { name: 'Ficar nesta tela' }).click();
    reporter.check('"Ficar nesta tela" não perde o que estava aberto', (await tab.locator('#m').isVisible()) && tab.url().endsWith('/app/comandas/mesas'));
    await tab.evaluate(`location.href = '/'`).catch(() => null);
    await tab.getByText('Sem conexão com o caixa').waitFor({ timeout: 8000 });
    await ligar();
    await tab.waitForURL(`${rede}/`, { timeout: 15000 });
    reporter.check('com o caixa de volta, segue para onde a pessoa ia', true);
    await tab.goto(`${rede}/app/comandas/mesas`);
    await tab.evaluate(`location.href = '/'`).catch(() => null);
    await tab.waitForURL(`${rede}/`, { timeout: 8000 });
    reporter.check('com conexão, navegar não muda nada', (await tab.locator('.erro-tela').count()) === 0);
    reporter.check('sem erros de JavaScript', erros.length === 0, erros.join(' | '));
  } catch (e) {
    reporter.check('execução sem exceção', false, (e as Error).message);
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}

void main();
