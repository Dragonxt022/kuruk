/**
 * QA E2E (Playwright) — tela Organizar produtos.
 *
 * Uma loja bagunçada de propósito: aceita cada tipo de sugestão pela tela e confere o que
 * ficou gravado, inclusive que o combo criado vende baixando o estoque das peças.
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/organizar-produtos.ts
 */
import { randomUUID } from 'node:crypto';
import type { Browser } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import {
  Reporter, setupServer, openBrowser, newPage, snapDir, snap, teardown, api, loginApi, loginUi, unwrap, type E2EServer,
} from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3633);
const SHOTS = snapDir('organizar-produtos');

async function main(): Promise<void> {
  const reporter = new Reporter('Organizar produtos');
  const check = reporter.check.bind(reporter);
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({ port: PORT, capabilities: [{ key: 'commercial.kits', module: 'commercial' }] });
    const { base } = server;
    const db = getSqlite();
    const admin = await loginApi(base);
    if (!admin) throw new Error('login admin falhou');
    const send = (method: string, route: string, body: unknown = {}) => api(base, route, { method, body: JSON.stringify(body) }, admin);
    const org = (rota: string, body: unknown) => send('POST', `/api/commercial/organizer/${rota}`, body);
    const one = <T>(sql: string, ...p: unknown[]): T => db.prepare(sql).get(...p) as T;
    const categoria = async (name: string) => (await unwrap<{ id: number }>(await send('POST', '/api/commercial/categories', { name }))).id;
    const produto = async (name: string, priceCents: number, costCents: number, categoryId?: number, estoque = 0) =>
      (await unwrap<{ id: number }>(await send('POST', '/api/commercial/products', {
        name, unit: 'un', priceCents, costCents, categoryId, trackStock: estoque > 0, initialStock: estoque || undefined,
      }))).id;
    const catDe = (id: number) => one<{ c: string | null }>(
      'SELECT c.name AS c FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?', id).c;

    const pasteis = await categoria('Pastéis');
    const pastelCat = await categoria('Pastel');
    const bebidas = await categoria('Bebidas');
    await categoria('Teste');
    const soInativo = await categoria('Sazonal');
    const pastel = await produto('Pastel de carne', 1000, 300, pasteis, 200);
    await produto('Pastel de queijo', 1000, 300, pasteis);
    const refri = await produto('Refrigerante lata', 600, 280, bebidas, 40);
    const avulso = await produto('Pastel de palmito', 1200, 350, pastelCat);
    const frango = await produto('Pastel de frango', 1000, 300);
    const uva = await produto('Sorvete de uva', 800, 300);
    const limao = await produto('Sorvete de limão', 800, 300);
    const misterio = await produto('Zyx', 900, 950);
    const inativo = await produto('Panetone', 900, 100, soInativo);
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(inativo);
    // 10 dias de vendas: o par sai junto, e o refrigerante gasta 3 por dia (30 em 10 dias).
    const venda = db.prepare(`INSERT INTO sales (status, subtotal_cents, total_cents, payment_method, created_at, uuid)
                              VALUES ('concluida', 1600, 1600, 'pix', datetime('now', ?), ?)`);
    const item = db.prepare(`INSERT INTO sale_items (sale_id, product_id, product_name, qty, unit_price_cents, total_cents) VALUES (?, ?, 'x', 1, ?, ?)`);
    const avulsa = (dia: string) => item.run(venda.run(dia, randomUUID()).lastInsertRowid, uva, 800, 800);
    for (let d = 0; d < 10; d++) {
      const dia = `-${d} days`;
      const { lastInsertRowid } = venda.run(dia, randomUUID());
      item.run(lastInsertRowid, pastel, 1000, 1000);
      item.run(lastInsertRowid, refri, 600, 600);
      avulsa(dia);
    }
    db.prepare(`INSERT INTO stock_movements (product_id, type, qty, balance_after, ref_entity, created_at, uuid)
                VALUES (?, 'saida', 30, 10, 'sale', datetime('now', '-2 days'), ?)`).run(refri, randomUUID());
    db.prepare('UPDATE products SET stock_qty = 10 WHERE id = ?').run(refri);

    reporter.section('Tela');
    browser = await openBrowser();
    const page = await newPage(browser);
    const errosJs: string[] = [];
    page.on('pageerror', (e) => errosJs.push(e.message));
    page.on('console', (m) => { if (/Alpine Expression Error|Content Security/i.test(m.text())) errosJs.push(m.text()); });
    await loginUi(page, base);
    await page.goto(`${base}/app/commercial/organizar`, { waitUntil: 'load' });
    const linha = (texto: string) => page.locator('.org-block tr:visible', { hasText: texto });
    const salvou = (rota: string) => page.waitForResponse((r) => r.url().endsWith(`/organizer/${rota}`) && r.request().method() === 'POST');
    const pronto = () => page.waitForResponse((r) => r.url().endsWith('/api/commercial/organizer'));
    await linha('Pastel de frango').waitFor();
    await page.waitForTimeout(400);
    await snap(page, SHOTS, 'categorias');
    check('sugestão já vem escolhida', await linha('Pastel de frango').locator('select').inputValue() === String(pasteis));
    const opcao = await linha('Sorvete de uva').locator('select').evaluate((s: HTMLSelectElement) => s.selectedOptions[0]?.text);
    check('categoria nova aparece escolhida', opcao === 'Criar “Sorvetes”', opcao);
    check('sem palpite fica para escolher', await linha('Zyx').locator('select').inputValue() === '');
    check('categoria só com produto inativo não é vazia', await linha('Sazonal').getByRole('button', { name: 'Excluir' }).count() === 0);

    reporter.section('Categorias');
    await Promise.all([salvou('categories'), pronto(), linha('Pastel de frango').getByRole('button', { name: 'Aceitar' }).click()]);
    check('um produto aceito', catDe(frango) === 'Pastéis', String(catDe(frango)));
    await linha('Pastel de frango').waitFor({ state: 'detached' });
    await linha('Zyx').locator('select').selectOption({ label: 'Bebidas' });
    await Promise.all([salvou('categories'), pronto(), page.getByRole('button', { name: 'Aceitar todas (3)' }).click()]);
    check('aceitar todas cria a categoria uma vez só', catDe(uva) === 'Sorvetes' && catDe(limao) === 'Sorvetes'
      && one<{ n: number }>("SELECT COUNT(*) AS n FROM categories WHERE name = 'Sorvetes'").n === 1);
    check('a troca feita à mão é respeitada', catDe(misterio) === 'Bebidas', String(catDe(misterio)));

    db.prepare("UPDATE products SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(avulso);
    await linha('Pastéis').getByRole('button', { name: 'Juntar' }).click();
    await Promise.all([salvou('merge-categories'), pronto(), page.locator('#confirm-ok').click()]);
    check('juntar leva os produtos para a que fica', catDe(avulso) === 'Pastéis', String(catDe(avulso)));
    check('a mudança vai para as outras máquinas', one<{ u: string }>('SELECT updated_at AS u FROM products WHERE id = ?', avulso).u > '2021');
    await linha('Teste').getByRole('button', { name: 'Excluir' }).click();
    await Promise.all([salvou('remove-empty-categories'), pronto(), page.locator('#confirm-ok').click()]);
    check('categoria vazia excluída', !one("SELECT 1 FROM categories WHERE name = 'Teste' AND deleted_at IS NULL"));
    await page.locator('.org-ok:visible', { hasText: 'Categorias em ordem' }).waitFor();

    reporter.section('Estoque');
    await page.getByRole('tab', { name: /Estoque/ }).click();
    const compra = await linha('Refrigerante lata').first().innerText();
    check('acaba em 3 dias, comprar 35', /3 dias/.test(compra) && /35 un/.test(compra), compra);
    await snap(page, SHOTS, 'estoque');
    await Promise.all([salvou('min-stock'), pronto(), page.getByRole('button', { name: 'Aceitar todos (1)' }).click()]);
    check('estoque mínimo gravado', one<{ m: number }>('SELECT min_stock AS m FROM products WHERE id = ?', refri).m === 21);

    reporter.section('Combo');
    await page.getByRole('tab', { name: /Combos/ }).click();
    await snap(page, SHOTS, 'combos');
    await linha('Pastel de carne + Refrigerante lata').getByRole('button', { name: 'Criar combo' }).click();
    check('preço sugerido no diálogo', await page.locator('#org-combo-preco').inputValue() === '14,50');
    await page.locator('#org-combo-nome').fill('Combo da casa');
    await page.locator('#org-combo-preco').fill('13,90');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/dialogo.png` });
    await Promise.all([salvou('combos'), pronto(), page.locator('dialog[open] button[type=submit]').click()]);
    const combo = one<{ id: number; price_cents: number; product_type: string } | undefined>(
      "SELECT id, price_cents, product_type FROM products WHERE name = 'Combo da casa'");
    check('combo criado com o preço escolhido', combo?.price_cents === 1390 && combo.product_type === 'combo', JSON.stringify(combo));
    check('combo criado some das sugestões', await linha('Pastel de carne + Refrigerante lata').count() === 0);
    await send('POST', '/api/finance/cash/open', { openingCents: 0 });
    const metodos = await unwrap<{ id: number; type: string }[]>(await api(base, '/api/store/payment-methods', {}, admin));
    const vende = await send('POST', '/api/store/sales', {
      items: [{ productId: combo?.id, qty: 1 }],
      payments: [{ methodId: metodos.find((m) => m.type === 'pix')!.id, amountCents: 1390 }], clientRequestId: randomUUID(),
    });
    check('combo vende', vende.ok, vende.ok ? '' : await vende.text());
    check('venda do combo baixa as peças', one<{ q: number }>('SELECT stock_qty AS q FROM products WHERE id = ?', refri).q === 9);

    reporter.section('Cadastro');
    await page.getByRole('tab', { name: /Cadastro/ }).click();
    check('produto sem lucro aparece com link', await linha('Zyx').getByRole('link', { name: 'Abrir' }).getAttribute('href')
      === `/app/commercial/produtos?editar=${misterio}`);
    await snap(page, SHOTS, 'cadastro');
    await page.getByRole('tab', { name: /Mais vendidos/ }).click();
    await page.locator('.org-block h2:visible', { hasText: 'O que mais fatura' }).waitFor();
    const primeiro = await page.locator('.org-block tbody tr:visible').first().innerText();
    check('mais vendidos na ordem', /^A\s+Pastel de carne/.test(primeiro), primeiro);
    await snap(page, SHOTS, 'mais-vendidos');

    reporter.section('Recusas');
    const recusas: [string, Response, number][] = [
      ['categoria que não existe', await org('categories', { items: [{ productId: uva, categoryId: 99999 }] }), 400],
      ['produto sem categoria escolhida', await org('categories', { items: [{ productId: uva }] }), 400],
      ['juntar a categoria nela mesma', await org('merge-categories', { keepId: pasteis, removeIds: [pasteis] }), 400],
      ['combo com um produto só', await org('combos', { name: 'X', priceCents: 100, productIds: [uva, uva] }), 400],
      ['combo com produto inativo', await org('combos', { name: 'X', priceCents: 100, productIds: [uva, inativo] }), 400],
      ['combo dentro de combo', await org('combos', { name: 'X', priceCents: 100, productIds: [uva, combo?.id] }), 400],
      ['sem login', await api(base, '/api/commercial/organizer'), 401],
    ];
    for (const [nome, r, status] of recusas) check(`recusa ${nome}`, r.status === status, String(r.status));
    await org('remove-empty-categories', { ids: [bebidas] });
    check('categoria com produto não é excluída', !!one('SELECT 1 FROM categories WHERE id = ? AND deleted_at IS NULL', bebidas));
    db.prepare('UPDATE capabilities SET enabled = 0 WHERE key = ?').run('commercial.kits');
    const semKit = await org('combos', { name: 'X', priceCents: 100, productIds: [uva, limao] });
    check('combo exige o recurso ligado', semKit.status === 403, String(semKit.status));

    const celular = await newPage(browser, { mobile: true });
    await loginUi(celular, base);
    await celular.goto(`${base}/app/commercial/organizar`, { waitUntil: 'load' });
    await celular.locator('.org-tab').first().waitFor();
    await celular.getByRole('tab', { name: /Cadastro/ }).click();
    await celular.waitForTimeout(400);
    const sobra = await celular.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('celular sem rolagem lateral', sobra <= 1, String(sobra));
    await snap(celular, SHOTS, 'celular');
    check('nenhum erro de JavaScript', errosJs.length === 0, errosJs.join(' | '));
  } catch (err) {
    check('execução sem exceção', false, err instanceof Error ? err.stack ?? err.message : String(err));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}

main();
