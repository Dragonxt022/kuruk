/**
 * QA E2E (Playwright) — editar uma variação não pode desligar o estoque dela.
 *
 * O formulário tratava a filha ("Camisa - M") como o produto-pai, que não tem saldo: abria
 * com "Não controla estoque" ligado e travado, e salvar o preço desligava o estoque.
 *
 * Uso: node scripts/test-isolated.js src/tests/e2e/variacao-controle-estoque.ts
 */
import type { Browser, Page } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import { Reporter, setupServer, openBrowser, newPage, loginUi, loginApi, api, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3621);

interface ProductsData {
  form: { id: number | null; price: string; noStockControl: boolean };
  stockLocked: boolean;
  q: string;
  rows: { id: number }[];
  load(): Promise<void>;
  openEdit(p: unknown): void;
  save(): Promise<void>;
}
type AlpineWindow = Window & { Alpine: { $data(el: Element | null): ProductsData } };

async function main(): Promise<void> {
  const reporter = new Reporter('Variação — controle de estoque na edição');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({ port: PORT, capabilities: [{ key: 'commercial.variantes', module: 'commercial' }] });
    const base = server.base;
    const cookie = await loginApi(base);
    if (!cookie) throw new Error('login via API falhou');
    const json = async (method: string, route: string, body?: object) => {
      const r = await api(base, `/api/commercial${route}`, { method, body: body ? JSON.stringify(body) : undefined }, cookie);
      const j = (await r.json()) as Record<string, unknown>;
      if (!r.ok) throw new Error(`${method} ${route}: ${JSON.stringify(j)}`);
      return (j.data ?? j) as Record<string, unknown>;
    };
    const attr = Number((await json('POST', '/attributes', { name: 'Tamanho' })).id);
    const valor = Number((await json('POST', `/attributes/${attr}/values`, { value: 'M' })).id);
    const pai = Number((await json('POST', '/products', { name: 'Camisa', priceCents: 7000, unit: 'un', productType: 'variante' })).id);
    await json('POST', `/products/${pai}/attributes/generate-variants`, { attributeValueIds: [valor] });
    const db = getSqlite();
    const linha = (id: number) => db.prepare('SELECT price_cents, track_stock, stock_qty FROM products WHERE id = ?').get(id) as
      { price_cents: number; track_stock: number; stock_qty: number };
    const filha = (db.prepare('SELECT id FROM products WHERE parent_product_id = ?').get(pai) as { id: number }).id;
    await json('POST', '/stock/move', { productId: filha, type: 'entrada', qty: 3, reason: 'teste' });

    browser = await openBrowser();
    const page: Page = await newPage(browser, { mobile: false });
    await loginUi(page, base);
    await page.goto(`${base}/app/commercial/produtos`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);

    /** Abre o formulário com a linha da própria lista (como no clique) e salva. */
    const editar = async (id: number, preco: string, semEstoque?: boolean) => {
      const travado = await page.evaluate(async (pid) => {
        const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="productsPage()"]'));
        d.q = 'Camisa'; // a filha só aparece na lista quando se busca
        await d.load();
        const p = d.rows.find((x) => Number(x.id) === pid);
        if (!p) throw new Error(`produto ${pid} fora da lista`);
        d.openEdit(p);
        return d.stockLocked;
      }, id);
      await page.waitForTimeout(400);
      await page.evaluate(async ({ v, s }) => {
        const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="productsPage()"]'));
        d.form.price = v;
        if (s != null) d.form.noStockControl = s;
        await d.save();
      }, { v: preco, s: semEstoque });
      await page.waitForTimeout(500);
      return travado;
    };

    let travado = await editar(filha, '79,90');
    let f = linha(filha);
    reporter.check('salvar o preço da variação grava o preço', f.price_cents === 7990, JSON.stringify(f));
    reporter.check('salvar o preço da variação mantém o controle de estoque', f.track_stock === 1 && f.stock_qty === 3, JSON.stringify(f));
    reporter.check('a chave de estoque da variação não fica travada', travado === false);

    await editar(filha, '79,90', true);
    reporter.check('dá para desligar o estoque da variação de propósito', linha(filha).track_stock === 0);
    await editar(filha, '79,90', false);
    f = linha(filha);
    reporter.check('e religar, com o saldo de antes', f.track_stock === 1 && f.stock_qty === 3, JSON.stringify(f));

    travado = await editar(pai, '70,00');
    reporter.check('o produto principal continua sem estoque próprio', travado === true && linha(pai).track_stock === 0);
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
