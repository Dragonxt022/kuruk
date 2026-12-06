/**
 * QA E2E (Playwright) — "Manter em tela cheia".
 *
 * Navegador não deixa um site reentrar em tela cheia sem gesto do usuário. A opção do aparelho
 * resolve assim: tela cheia cai (ou a página abre fora dela) -> aparece o aviso -> o próximo
 * toque volta. Este teste trava o ciclo inteiro e o fato de a opção vir DESLIGADA por padrão.
 *
 * Uso: node scripts/test-isolated.js src/tests/e2e/tela-cheia-mantida.ts
 */
import { Reporter, setupServer, openBrowser, newPage, loginUi, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3640);

async function main(): Promise<void> {
  const reporter = new Reporter('Manter em tela cheia');
  let server: E2EServer | undefined;
  try {
    server = await setupServer({ port: PORT });
    const browser = await openBrowser();
    const page = await newPage(browser);
    await loginUi(page, server.base);

    const estado = () =>
      page.evaluate(() => ({
        fs: !!document.fullscreenElement,
        aviso: !!document.querySelector('.fs-keeper-banner'),
        pref: localStorage.getItem('kuruk:keep-fullscreen'),
      }));

    let e = await estado();
    reporter.check('padrão: opção desligada, sem aviso e fora da tela cheia', e.pref === null && !e.aviso && !e.fs);

    // Liga a opção (como o botão do menu faz) e abre a página de novo, já fora da tela cheia.
    await page.evaluate(() => localStorage.setItem('kuruk:keep-fullscreen', '1'));
    await page.goto(`${server.base}/`, { waitUntil: 'load' });
    await page.waitForSelector('.fs-keeper-banner', { timeout: 5000 });
    reporter.check('página aberta fora da tela cheia mostra o aviso', true);

    // O próximo toque volta para a tela cheia.
    await page.mouse.click(300, 300);
    await page.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 5000 });
    e = await estado();
    reporter.check('toque volta para a tela cheia', e.fs);
    reporter.check('aviso some em tela cheia', !e.aviso);

    // Cai de novo (Esc / sistema): o aviso volta e outro toque reentra.
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForSelector('.fs-keeper-banner', { timeout: 5000 });
    reporter.check('ao sair da tela cheia o aviso reaparece', true);
    await page.mouse.click(320, 320);
    await page.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 5000 });
    reporter.check('segundo toque reentra na tela cheia', true);

    // "Desligar" no aviso apaga a preferência.
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForSelector('.fs-keeper-banner .fs-keeper-off', { timeout: 5000 });
    await page.click('.fs-keeper-banner .fs-keeper-off');
    await page.waitForTimeout(300);
    e = await estado();
    reporter.check('Desligar remove o aviso e a preferência', !e.aviso && e.pref === '0', `pref=${e.pref}`);
    await page.mouse.click(300, 300);
    await page.waitForTimeout(400);
    reporter.check('desligado: toque não força tela cheia', !(await estado()).fs);

    await teardown(server.server, browser);
  } catch (err) {
    console.error('[e2e-tela-cheia] erro fatal:', err);
    reporter.check('execução sem exceção', false, (err as Error).message);
  }
  reporter.finish();
}

void main();
