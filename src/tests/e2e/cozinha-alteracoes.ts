/**
 * QA E2E (Playwright) — Garçom altera o pedido depois do envio.
 *
 * Quantidade, observação, acompanhamento, viagem e item retirado mudavam em silêncio no
 * painel da cozinha. Agora a linha muda de cor, diz o que mudou, toca um som e só volta ao
 * normal com "Ok, vi"; item retirado vira uma faixa no topo.
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/cozinha-alteracoes.ts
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

const PORT = Number(process.env.KURUK_PORT ?? 3647);
const SHOTS = snapDir('e2e-cozinha-alteracoes');

interface Ticket {
  id: number;
  status: string;
  items: { id: number; status: string; qty: number }[];
}

async function main(): Promise<void> {
  const reporter = new Reporter('Cozinha — pedido alterado');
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
      const r = await api(base, route, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, cookie);
      if (!r.ok) throw new Error(`${method} ${route} ${r.status}: ${await r.text()}`);
      const j = (await r.json()) as { data?: T };
      return (j.data ?? j) as T;
    };

    const mesa = await call<{ id: number }>('POST', '/api/comandas/tables', { label: 'Mesa 01' });
    const produto = await call<{ id: number }>('POST', '/api/commercial/products', { name: 'X-File Combo', priceCents: 2600 });
    await call('POST', '/api/foodservice/kitchen-routing', { productId: produto.id, station: 'Cozinha' });
    const comanda = await call<{ id: number }>('POST', '/api/comandas/comandas', { tableId: mesa.id });
    const item = await call<{ id: number }>('POST', `/api/comandas/comandas/${comanda.id}/items`, { productId: produto.id, qty: 1 });
    await call('POST', `/api/comandas/comandas/${comanda.id}/enviar-cozinha`);

    const todos = () => call<Ticket[]>('GET', '/api/foodservice/kitchen/tickets');
    // O primeiro pedido enviado é o de menor id (a lista vem pelo mais recente).
    const ticket = async (): Promise<Ticket> => (await todos()).sort((a, b) => a.id - b.id)[0];
    const ticketCom = async (qty: number): Promise<Ticket> =>
      (await todos()).find((k) => k.items.some((i) => i.qty === qty))!;

    browser = await openBrowser();
    const page = await newPage(browser, { mobile: true });
    // Registra o que a tela manda tocar (o navegador de teste não tem saída de áudio).
    // Em texto: compilada, a função levaria um auxiliar do tsx que não existe na página.
    await page.addInitScript(`
      window.tocados = [];
      HTMLMediaElement.prototype.play = function () {
        if (!this.muted) window.tocados.push(this.src.split('/').pop());
        return Promise.resolve();
      };
    `);
    await loginUi(page, base);
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });
    await page.waitForSelector('.kds-card', { state: 'visible', timeout: 10000 });

    const tocados = () => page.evaluate(() => (window as unknown as { tocados: string[] }).tocados);
    const muda = async (qty: number) =>
      (await call<{ kitchen: string }>('PUT', `/api/comandas/comandas/${comanda.id}/items/${item.id}/qty`, { qty })).kitchen;
    const aviso = page.locator('.kds-mudou');
    const espera = (texto: string) => aviso.filter({ hasText: texto }).waitFor({ state: 'visible', timeout: 12000 });
    const cor = () => page.locator('.kds-item').first().evaluate((el) => getComputedStyle(el).backgroundColor);

    reporter.section('Pendente: de 1 para 2');
    const corAntes = await cor();
    reporter.check('sem mudança não há aviso nem som', !(await aviso.isVisible()) && (await tocados()).length === 0);
    reporter.check('servidor atualiza a cozinha', (await muda(2)) === 'atualizado');
    await espera('Mudou de 1 para 2');
    reporter.check('mostra "Mudou de 1 para 2"', true);
    reporter.check('a linha muda de cor', (await cor()) !== corAntes, `${corAntes} -> ${await cor()}`);
    const cabe = () => page.evaluate(() => {
      const card = document.querySelector('.kds-card')!.getBoundingClientRect();
      return ['.kds-item-qty', '.kds-item-name', '.kds-item-action'].every((sel) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        return r.width > 20 && r.left >= card.left && r.right <= card.right + 1 && r.bottom <= card.bottom + 1;
      });
    });
    reporter.check('o aviso não empurra nome e botões para fora (celular)', await cabe());
    const sons = await tocados();
    reporter.check('toca um som próprio, uma vez', sons.length === 1 && !['pedido.mp3', 'pedido8.mp3'].includes(sons[0]), sons.join());
    await snap(page, SHOTS, 'pendente-1-para-2');

    await page.reload({ waitUntil: 'load' });
    await espera('Mudou de 1 para 2');
    reporter.check('recarregar a página mantém o aviso', true);
    await aviso.locator('button').click();
    await aviso.waitFor({ state: 'hidden' });
    await page.waitForTimeout(600); // a cor volta com transição
    reporter.check('"Ok, vi" tira o destaque', (await cor()) === corAntes, await cor());

    reporter.section('Em preparo: de 2 para 1');
    const t = await ticket();
    await call('PUT', `/api/foodservice/kitchen/tickets/${t.id}/items/${t.items[0].id}/status`, { status: 'preparo' });
    await page.locator('.kds-item-preparo').waitFor({ timeout: 12000 });
    reporter.check('servidor atualiza mesmo em preparo', (await muda(1)) === 'atualizado' && (await ticket()).items[0].qty === 1);
    await espera('Mudou de 2 para 1');
    reporter.check('mostra "Mudou de 2 para 1"', true);
    await snap(page, SHOTS, 'preparo-2-para-1');
    await page.locator('.kds-item-action').first().click();
    await aviso.waitFor({ state: 'hidden', timeout: 12000 });
    reporter.check('avançar o item também confirma', true);

    reporter.section('Observação e viagem, em preparo');
    await call('PUT', `/api/foodservice/kitchen/tickets/${t.id}/items/${t.items[0].id}/status`, { status: 'preparo' });
    await page.locator('.kds-item-preparo').waitFor({ timeout: 12000 });
    const rota = `/api/comandas/comandas/${comanda.id}/items`;
    await call('PUT', `${rota}/${item.id}/notes`, { notes: 'sem cebola' });
    await espera('Observação nova');
    await call('PUT', `${rota}/${item.id}/notes`, { notes: 'sem tomate' });
    await call('PUT', `${rota}/${item.id}/takeaway`, { paraViagem: true });
    await espera('Agora é para viagem');
    const texto = await aviso.innerText();
    reporter.check('junta observação e viagem no mesmo aviso', /Observação nova/.test(texto), texto);
    await snap(page, SHOTS, 'observacao-e-viagem');
    await call('PUT', `${rota}/${item.id}/takeaway`, { paraViagem: false });
    await call('PUT', `${rota}/${item.id}/notes`, { notes: '' });
    await aviso.waitFor({ state: 'hidden', timeout: 12000 });
    reporter.check('voltou ao que era: o destaque some sozinho', true);

    reporter.section('Acompanhamento');
    const acomp = await call<{ id: number }>('POST', '/api/commercial/products', { name: 'Granola', priceCents: 200 });
    const grupo = '7d9f1a52-3b0e-4d55-9c1b-6f1f0a2b3c4d';
    const base1 = await call<{ id: number }>('POST', rota, { productId: produto.id, qty: 1, lineGroupUuid: grupo });
    const extra = await call<{ id: number }>('POST', rota, { productId: acomp.id, qty: 1, lineGroupUuid: grupo });
    await call('POST', `/api/comandas/comandas/${comanda.id}/enviar-cozinha`);
    await page.locator('.kds-item-complements', { hasText: 'Granola' }).waitFor({ timeout: 12000 });
    await call('DELETE', `${rota}/${extra.id}`);
    await espera('Acompanhamento mudou. Era: Granola');
    reporter.check('tirar o acompanhamento avisa', true);

    reporter.section('Item retirado');
    const faixa = page.locator('.kds-retirado');
    reporter.check('sem retirada não há faixa', (await faixa.count()) === 0);
    const antesDeTirar = (await tocados()).length;
    await call('DELETE', `${rota}/${base1.id}`);
    await faixa.filter({ hasText: 'X-File Combo' }).waitFor({ timeout: 12000 });
    reporter.check('faixa diz mesa e item', /Mesa 01.*1x X-File Combo/.test(await faixa.innerText()), await faixa.innerText());
    reporter.check('retirar toca som', (await tocados()).length > antesDeTirar);
    await snap(page, SHOTS, 'retirado');
    await page.reload({ waitUntil: 'load' });
    await faixa.waitFor({ timeout: 12000 });
    await faixa.locator('button').click();
    reporter.check('faixa fica após recarregar e sai com "Ok, vi"', (await faixa.count()) === 0);
    // Dois itens no mesmo pedido, um já em preparo: sai só o retirado.
    const x = await call<{ id: number }>('POST', rota, { productId: produto.id, qty: 2 });
    await call('POST', rota, { productId: produto.id, qty: 5 });
    await call('POST', `/api/comandas/comandas/${comanda.id}/enviar-cozinha`);
    await page.locator('.kds-item-qty', { hasText: '5x' }).waitFor({ timeout: 12000 });
    const t2 = await ticketCom(5);
    await call('PUT', `/api/foodservice/kitchen/tickets/${t2.id}/items/${t2.items.find((k) => k.qty === 2)!.id}/status`, { status: 'preparo' });
    await page.locator('.kds-item-preparo .kds-item-qty', { hasText: '2x' }).waitFor({ timeout: 12000 });
    await call('DELETE', `${rota}/${x.id}`);
    await faixa.filter({ hasText: 'já em preparo' }).waitFor({ timeout: 12000 });
    reporter.check('item em preparo retirado também avisa; o resto fica', (await ticketCom(5)).items.length === 1);
    await snap(page, SHOTS, 'retirado-em-preparo');
    await faixa.locator('button').click();
    await call('PUT', `/api/foodservice/kitchen/tickets/${t2.id}/status`, { status: 'entregue' });
    await page.locator('.kds-item-qty', { hasText: '5x' }).waitFor({ state: 'detached', timeout: 12000 });
    reporter.check('entregar um pedido não é tratado como retirada', (await faixa.count()) === 0);
    await call('PUT', `/api/foodservice/kitchen/tickets/${t.id}/items/${t.items[0].id}/status`, { status: 'pronto' });

    reporter.section('Pronto');
    reporter.check('item pronto não muda e o garçom é avisado',
      (await muda(3)) === 'ja_em_producao' && (await ticket()).items[0].qty === 1);

    reporter.section('Painel fechado durante a mudança');
    await call('PUT', `/api/foodservice/kitchen/tickets/${t.id}/items/${t.items[0].id}/status`, { status: 'pendente' });
    await page.locator('.kds-item-pendente').waitFor({ timeout: 12000 });
    await page.goto('about:blank');
    await muda(4);
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });
    await espera('Mudou de 1 para 4');
    reporter.check('ao reabrir, a cozinha ainda é avisada', true);
    const largura = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    reporter.check('cabe no celular', largura <= 0, String(largura));
    await page.setViewportSize({ width: 1024, height: 768 });
    reporter.check('o aviso não empurra nome e botões para fora (tablet)', await cabe());
    await page.waitForTimeout(1500);
    await snap(page, SHOTS, 'tablet');
    await page.setViewportSize({ width: 768, height: 1024 });
    reporter.check('o aviso não empurra nome e botões para fora (tablet em pé)', await cabe());

    await teardown(server.server, browser);
  } catch (e) {
    console.error('[e2e-cozinha] erro fatal:', e);
    reporter.check('execução sem exceção', false, (e as Error).message);
    if (server && browser) await teardown(server.server, browser);
  }

  reporter.finish();
}

void main();
