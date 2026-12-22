/**
 * QA E2E (Playwright) — PDV: leitor de código de barras.
 *
 * O leitor é um teclado muito rápido: manda o código e o Enter em poucos milésimos, antes
 * do atraso de 250 ms da busca. Este teste digita nessa velocidade, não no passo humano.
 *
 * Uso: node scripts/test-isolated.js src/tests/e2e/pdv-leitor.ts
 */
import type { Browser } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import { Reporter, setupServer, openBrowser, newPage, loginUi, loginApi, api, snapDir, snap, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3618);
const SHOTS = snapDir('e2e-pdv-leitor');
const CAMISETA = '7891000100103';
const CALCA = '7891234567895';
const CAMISA_DK = '7894900011517';
const REGATA_P = '7896004000855';
const REGATA_MG = '7891910000197';

interface Line { name: string; qty: number }
interface PdvData { cart: Line[]; q: string; canConfirm(): boolean; lastSaleId: number | null }
type AlpineWindow = Window & { Alpine: { $data(el: Element | null): PdvData } };

async function main(): Promise<void> {
  const reporter = new Reporter('PDV — leitor de código de barras');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({ port: PORT, capabilities: [{ key: 'commercial.variantes', module: 'commercial' }] });
    const cookie = await loginApi(server.base);
    if (!cookie) throw new Error('login via API falhou');
    const mk = async (body: object) => {
      const r = await api(server!.base, '/api/commercial/products', { method: 'POST', body: JSON.stringify(body) }, cookie);
      if (!r.ok) throw new Error(await r.text());
    };
    // Camisa DK: um código só para P, M e G, no produto. Regata: um código por tamanho.
    const json = async (method: string, route: string, body: object) => {
      const r = await api(server!.base, `/api/commercial${route}`, { method, body: JSON.stringify(body) }, cookie);
      const j = (await r.json()) as Record<string, unknown>;
      return { status: r.status, body: (j.data ?? j) as Record<string, unknown>, error: String(j.error ?? '') };
    };
    const tamanho = Number((await json('POST', '/attributes', { name: 'Tamanho' })).body.id);
    const valores: number[] = [];
    for (const value of ['P', 'M', 'G']) valores.push(Number((await json('POST', `/attributes/${tamanho}/values`, { value })).body.id));
    const comTamanhos = async (name: string, barcode?: string) => {
      const id = Number((await json('POST', '/products', { name, priceCents: 7000, unit: 'un', productType: 'variante', barcode })).body.id);
      const g = await json('POST', `/products/${id}/attributes/generate-variants`, { attributeValueIds: valores });
      if (g.status >= 400) throw new Error('gerar variantes: ' + g.error);
      const r = await api(server!.base, `/api/commercial/products/${id}/variants`, {}, cookie);
      const j = (await r.json()) as { data?: { id: number; name: string }[] };
      return { id, filhas: (j.data ?? j) as { id: number; name: string }[] };
    };
    const camisa = await comTamanhos('Camisa DK', CAMISA_DK);
    const regata = await comTamanhos('Regata');
    await mk({ name: 'Camiseta', priceCents: 5000, unit: 'un', barcode: CAMISETA });
    await mk({ name: 'Calça', priceCents: 9000, unit: 'un', barcode: CALCA });
    await mk({ name: 'Vestido', priceCents: 9000, unit: 'un', barcode: '11052063A' });
    await mk({ name: 'Cinto', priceCents: 3000, unit: 'un', barcode: '45476' });
    await mk({ name: 'Meia azul', priceCents: 1000, unit: 'un' });
    await mk({ name: 'Meia preta', priceCents: 1000, unit: 'un' });

    browser = await openBrowser();
    const page = await newPage(browser, { mobile: false });
    await loginUi(page, server.base);
    await page.goto(`${server.base}/app/store/pdv`, { waitUntil: 'load' });
    await page.waitForSelector('[x-data="pdvPage()"]', { state: 'attached' });
    await page.waitForTimeout(1200);

    const estado = () => page.evaluate(() => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      return { cart: d.cart.map((i) => `${i.name} x${i.qty}`).join(', '), q: d.q };
    });
    const bipar = async (code: string) => {
      await page.keyboard.type(code);
      await page.keyboard.press('Enter');
    };
    const conferir = async (label: string, cart: string, q = '') => {
      await page.waitForTimeout(900);
      const e = await estado();
      reporter.check(label, e.cart === cart && e.q === q, JSON.stringify(e));
    };

    await page.click('[x-ref="search"]');
    await bipar(CAMISETA);
    await conferir('um bipe coloca o produto no carrinho', 'Camiseta x1');
    await bipar(CAMISETA);
    await conferir('bipar o mesmo produto soma e limpa o campo', 'Camiseta x2');
    await bipar(CAMISETA);
    await bipar(CALCA);
    await bipar(CALCA);
    await conferir('três bipes colados entram todos, sem linha repetida', 'Camiseta x3, Calça x2');
    await bipar(`3*${CALCA}`);
    await conferir('quantidade antes do código continua valendo', 'Camiseta x3, Calça x5');

    await bipar('11052063a');
    await conferir('letra minúscula acha o código cadastrado em maiúscula', 'Camiseta x3, Calça x5, Vestido x1');
    await bipar('0045476');
    await conferir('zeros a mais na frente ainda acham o produto', 'Camiseta x3, Calça x5, Vestido x1, Cinto x1');
    await page.evaluate(() => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      d.cart = d.cart.slice(0, 2);
    });

    await bipar('7890000000000');
    await conferir('código desconhecido não mexe no carrinho', 'Camiseta x3, Calça x5');
    reporter.check('código desconhecido avisa o operador',
      (await page.getByText('Nenhum produto com').count()) > 0);

    await bipar('Meia');
    await conferir('nome com vários resultados mostra a lista para escolher', 'Camiseta x3, Calça x5', 'Meia');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
    const escolhido = await estado();
    reporter.check('setas e Enter ainda escolhem da lista', /, Meia (azul|preta) x1$/.test(escolhido.cart), escolhido.cart);

    reporter.section('Variações');
    const limpar = () => page.evaluate(() => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      d.cart = [];
    });
    const opcoes = () => page.locator('.pdv-result:visible .name').allInnerTexts();
    await limpar();
    await bipar(CAMISA_DK);
    await page.keyboard.press('Enter'); // leitor com Enter duplo
    await conferir('código igual em P, M e G não escolhe sozinho', '');
    reporter.check('mostra a lista com os três tamanhos', (await opcoes()).length === 3, JSON.stringify(await opcoes()));
    await snap(page, SHOTS, 'lista-de-tamanhos');
    await page.waitForTimeout(300);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await conferir('seta e Enter escolhem o tamanho', 'Camisa DK - M x1');
    await bipar(`2*${CAMISA_DK}`);
    await page.waitForTimeout(700);
    await page.locator('.pdv-result:visible').nth(2).click();
    await conferir('clique escolhe e respeita a quantidade', 'Camisa DK - M x1, Camisa DK - G x2');
    await bipar(CAMISA_DK);
    await page.waitForTimeout(700);
    await bipar(CAMISETA);
    await conferir('bipar outro produto fecha a lista e segue a venda', 'Camisa DK - M x1, Camisa DK - G x2, Camiseta x1');
    reporter.check('lista fechada', (await opcoes()).length === 0);

    const outra = await browser.newContext({ viewport: { width: 1400, height: 900 }, storageState: await page.context().storageState() });
    const cad = await outra.newPage();
    await cad.goto(`${server.base}/app/commercial/produtos`, { waitUntil: 'load' });
    await cad.waitForTimeout(800);
    await cad.evaluate(async (row) => {
      const el = [...document.querySelectorAll('[x-data]')].find((x) => 'openEdit' in ((window as unknown as AlpineWindow).Alpine.$data(x) as object));
      await ((window as unknown as AlpineWindow).Alpine.$data(el!) as unknown as { openEdit(p: object): Promise<void> }).openEdit(row);
    }, getSqlite().prepare('SELECT * FROM products WHERE id = ?').get(regata.id) as object);
    const campos = cad.locator('[data-variant-barcode]');
    await campos.first().waitFor({ timeout: 8000 });
    reporter.check('cadastro tem campo de código em cada variação', (await campos.count()) === 3);
    // A grade vem em ordem alfabética (G, M, P); o Enter do leitor desce para a próxima.
    await campos.nth(0).click();
    for (const code of [REGATA_MG, REGATA_MG, REGATA_P]) { await cad.keyboard.type(code); await cad.keyboard.press('Enter'); await cad.waitForTimeout(300); }
    await campos.nth(0).scrollIntoViewIfNeeded();
    await snap(cad, SHOTS, 'cadastro-variantes');
    await outra.close();

    await limpar();
    await page.click('[x-ref="search"]');
    await bipar(REGATA_P);
    await conferir('código próprio entra direto', 'Regata - P x1');
    await bipar(REGATA_MG);
    await page.waitForTimeout(700);
    reporter.check('código dividido só por M e G lista os dois', (await opcoes()).length === 2, JSON.stringify(await opcoes()));
    await page.keyboard.press('Escape');

    const alheio = await json('PUT', `/products/${camisa.filhas[0].id}`, { barcode: REGATA_P });
    reporter.check('produto diferente continua proibido de repetir código', alheio.status === 409, `${alheio.status} ${alheio.error}`);
    const edit = await api(server.base, `/api/commercial/products/by-barcode/${REGATA_MG}?edit=1`, {}, cookie);
    const pai = (await edit.json()) as { data?: { id: number } };
    reporter.check('bipar código dividido no cadastro abre o produto-pai', (pai.data ?? (pai as { id?: number })).id === regata.id);

    // Leitor que manda dois Enters com a venda já paga: não pode finalizar sozinho.
    await page.evaluate(() => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      d.canConfirm = () => true;
      (d as unknown as { finish: () => void }).finish = () => { (window as unknown as { finalizou: boolean }).finalizou = true; };
    });
    await bipar(CAMISETA);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
    reporter.check('Enter duplo do leitor não finaliza a venda',
      !(await page.evaluate(() => (window as unknown as { finalizou?: boolean }).finalizou)));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    reporter.check('Enter do operador, com o campo vazio, ainda finaliza',
      !!(await page.evaluate(() => (window as unknown as { finalizou?: boolean }).finalizou)));
    await snap(page, SHOTS, 'carrinho');
  } catch (e) {
    reporter.check('execução sem exceção', false, e instanceof Error ? e.message : String(e));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}
main();
