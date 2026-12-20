/**
 * QA E2E (Playwright) — observação do item na mesa.
 *
 * Confere as sugestões por produto (histórico da loja, ingredientes e tipo), a janela do
 * garçom e o que chega à cozinha.
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/observacao-inteligente.ts
 */
import type { Browser } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import { splitNote, type NoteSuggestions } from '../../modules/comandas/noteSuggestions';
import {
  Reporter, setupServer, openBrowser, newPage, snapDir, snap, teardown, api, loginApi, loginUi, unwrap,
  type E2EServer,
} from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3632);
const SHOTS = snapDir('e2e-observacao');

async function main(): Promise<void> {
  const reporter = new Reporter('Observação inteligente');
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
    const db = getSqlite();
    const admin = await loginApi(base);
    if (!admin) throw new Error('login admin falhou');
    const send = (method: string, route: string, body: unknown = {}) =>
      api(base, route, { method, body: JSON.stringify(body) }, admin);
    const produto = async (name: string, description?: string) => (await unwrap<{ id: number }>(
      await send('POST', '/api/commercial/products', { name, unit: 'un', priceCents: 1000, trackStock: false, description }),
    )).id;
    const burger = await produto('Hambúrguer da casa', 'Pão, carne, queijo, bacon e picles');
    const suco = await produto('Suco de morango', 'Morango, açúcar e gelo');
    const agua = await produto('Água com gás');
    await send('POST', '/api/foodservice/kitchen-routing', { productId: burger, station: 'Chapa', estimatedMinutes: 10 });

    let n = 0;
    const abrir = async () => {
      const t = await unwrap<{ id: number }>(await send('POST', '/api/comandas/tables', { label: `Mesa O${++n}` }));
      return (await unwrap<{ id: number }>(await send('POST', '/api/comandas/comandas', { tableId: t.id }))).id;
    };
    const lancar = async (cid: number, productId: number, qty = 1, notes?: string) => (await unwrap<{ id: number }>(
      await send('POST', `/api/comandas/comandas/${cid}/items`, { productId, qty, notes }))).id;
    const sugestoes = async (...ids: number[]) => (await unwrap<{ products: Record<number, NoteSuggestions> }>(
      await api(base, `/api/comandas/comandas/note-suggestions?products=${ids.join(',')}`, {}, admin))).products;

    reporter.section('Escrita uniformizada');
    reporter.check('abreviações e quantidade', JSON.stringify(splitNote('1x s/ cebola., c/ gelo')) === '["Sem cebola","Com gelo"]',
      JSON.stringify(splitNote('1x s/ cebola., c/ gelo')));
    reporter.check('número e alergia não viram botão', splitNote('mesa 3, ALERGIA A camarão').length === 0);

    reporter.section('Sugestões por produto');
    const s = await sugestoes(burger, suco, agua);
    reporter.check('ingredientes viram "Sem …"',
      ['Sem queijo', 'Sem bacon', 'Sem picles'].every((t) => s[burger]!.suggested.includes(t)), s[burger]!.suggested.join(' | '));
    reporter.check('não oferece tirar o que o produto não leva', !s[burger]!.suggested.includes('Sem cebola'));
    reporter.check('hambúrguer tem ponto da carne', s[burger]!.suggested.includes('Ao ponto'));
    reporter.check('suco não tem ponto da carne nem "Sem morango"',
      s[suco]!.suggested.includes('Sem gelo') && !s[suco]!.suggested.some((t) => /passado|ponto|morango/i.test(t)), s[suco]!.suggested.join(' | '));
    reporter.check('água cai nas opções de bebida', s[agua]!.suggested.includes('Com gelo e limão'), s[agua]!.suggested.join(' | '));

    reporter.section('Aprende com a loja');
    await lancar(await abrir(), burger, 1, 'pão sem gergelim, recado avulso');
    await lancar(await abrir(), burger, 1, 'Pao sem gergelim');
    const qr = await abrir();
    const qr2 = await abrir();
    for (const c of [qr, qr2]) {
      const id = await lancar(c, burger, 1, 'texto do cliente');
      db.prepare("UPDATE comanda_items SET origem = 'cliente_qr' WHERE id = ?").run(id);
    }
    const c1 = await abrir();
    const i1 = await lancar(c1, burger, 3);
    // Salvar uma observação renova o que a loja aprendeu.
    await send('PUT', `/api/comandas/comandas/${c1}/items/${i1}/notes`, { notes: '' });
    const l = (await sugestoes(burger))[burger]!;
    reporter.check('o que se repete aparece primeiro', l.learned.length === 1 && l.learned[0] === 'Pão sem gergelim', l.learned.join(' | '));
    reporter.check('texto do cliente no QR não vira botão', ![...l.learned, ...l.suggested].includes('Texto do cliente'));

    reporter.section('Janela do garçom');
    browser = await openBrowser();
    const page = await newPage(browser);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await loginUi(page, base);
    await page.goto(`${base}/app/comandas/mesas/${c1}`, { waitUntil: 'load' });
    const dlg = page.locator('dialog[open]');
    const texto = dlg.locator('textarea');
    const chip = (t: string) => dlg.locator('.obs-chip', { hasText: t }).first();
    await page.locator('.ped-btn', { hasText: 'Obs.' }).first().click();
    await chip('gergelim').waitFor();
    await chip('Ao ponto').click();
    await chip('Bem passado').click();
    reporter.check('pontos da carne não se acumulam', (await texto.inputValue()) === 'Bem passado', await texto.inputValue());
    await dlg.locator('.obs-qtd', { hasText: 'Só 1' }).click();
    await chip('Sem bacon').click();
    reporter.check('vale só para uma unidade', (await texto.inputValue()) === 'Bem passado, 1x Sem bacon', await texto.inputValue());
    await snap(page, SHOTS, 'janela');
    await page.setViewportSize({ width: 390, height: 844 });
    await snap(page, SHOTS, 'janela-celular');
    const largura = await dlg.evaluate((d: HTMLElement) => d.scrollWidth - d.clientWidth);
    reporter.check('cabe no celular', largura <= 1, String(largura));
    await page.setViewportSize({ width: 1280, height: 800 });
    await dlg.locator('button', { hasText: 'Alergia a' }).click();
    await page.waitForTimeout(200);
    await page.keyboard.type('camarão');
    reporter.check('alergia vem primeiro', (await texto.inputValue()).startsWith('ALERGIA A camarão'), await texto.inputValue());
    await page.keyboard.press('Enter');
    await dlg.waitFor({ state: 'detached' });

    reporter.section('O que chega à cozinha');
    const ticket = () => db.prepare('SELECT notes, status, qty FROM kitchen_ticket_items WHERE comanda_item_id = ?').get(i1) as
      { notes: string | null; status: string; qty: number };
    await send('POST', `/api/comandas/comandas/${c1}/enviar-cozinha`);
    reporter.check('observação vai no pedido', /camarão.*1x Sem bacon/.test(ticket().notes ?? ''), String(ticket().notes));
    await send('PUT', `/api/comandas/comandas/${c1}/items/${i1}/qty`, { qty: 2 });
    reporter.check('mudar a quantidade não apaga a observação', /camarão/.test(ticket().notes ?? ''), String(ticket().notes));
    reporter.check('a cozinha vê a quantidade nova', ticket().qty === 2, String(ticket().qty));
    const muda = async (notes: string) => (await unwrap<{ kitchen: string }>(await send(
      'PUT', `/api/comandas/comandas/${c1}/items/${i1}/notes`, { notes }))).kitchen;
    reporter.check('na fila, a cozinha recebe a mudança', (await muda('Alergia a ovo')) === 'atualizado' && ticket().notes === 'Alergia a ovo');
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });
    await page.locator('.kds-item-notes.is-alergia').first().waitFor({ timeout: 10000 });
    reporter.check('alergia em destaque na cozinha', true);
    await snap(page, SHOTS, 'cozinha');
    db.prepare("UPDATE kitchen_ticket_items SET status = 'preparo' WHERE comanda_item_id = ?").run(i1);
    reporter.check('em preparo, a mudança ainda chega', (await muda('Sem sal')) === 'atualizado' && ticket().notes === 'Sem sal');
    db.prepare("UPDATE kitchen_ticket_items SET status = 'pronto' WHERE comanda_item_id = ?").run(i1);
    reporter.check('depois de pronto, a tela é avisada', (await muda('Sem ovo')) === 'ja_em_producao' && ticket().notes === 'Sem sal');
    await page.goto(`${base}/app/comandas/mesas/${c1}`, { waitUntil: 'load' });
    await page.locator('.ped-btn', { hasText: 'Obs.' }).first().click();
    await dlg.locator('.obs-alerta').waitFor({ state: 'visible' });
    reporter.check('janela avisa para falar com o cozinheiro', true);
    reporter.check('sem erros de JavaScript', errors.length === 0, errors.join(' | '));
  } catch (err) {
    reporter.check('execução sem exceção', false, err instanceof Error ? err.stack ?? err.message : String(err));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}

void main();
