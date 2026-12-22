/**
 * QA E2E (Playwright) — PDV: item vendido por peso nunca soma na linha existente.
 * Uso: node scripts/test-isolated.js src/tests/e2e/pdv-peso-linhas-separadas.ts
 */
import type { Browser } from 'playwright';
import { Reporter, setupServer, openBrowser, newPage, loginUi, loginApi, api, snapDir, snap, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3616);
const SHOTS = snapDir('e2e-pdv-peso');

interface CartLine { productId: number; qty: number }
interface PdvData {
  cart: CartLine[];
  add(product: { id: number; name: string; price_cents: number; unit: string }, qty: number): Promise<void>;
}
type AlpineWindow = Window & { Alpine: { $data(el: Element | null): PdvData } };

async function main(): Promise<void> {
  const reporter = new Reporter('PDV — itens por peso em linhas separadas');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({ port: PORT, capabilities: [] });
    const cookie = await loginApi(server.base);
    if (!cookie) throw new Error('login via API falhou');
    const mk = async (body: object) => {
      const r = await api(server!.base, '/api/commercial/products', { method: 'POST', body: JSON.stringify(body) }, cookie);
      if (!r.ok) throw new Error(await r.text());
      const j = (await r.json()) as { data?: { id: number } };
      return (j.data ?? j) as { id: number };
    };
    const sorvete = await mk({ name: 'Sorvete self-service', priceCents: 6500, unit: 'kg' });
    const agua = await mk({ name: 'Água 500ml', priceCents: 300, unit: 'un' });

    browser = await openBrowser();
    const page = await newPage(browser, { mobile: false });
    await loginUi(page, server.base);
    await page.goto(`${server.base}/app/store/pdv`, { waitUntil: 'load' });
    await page.waitForSelector('[x-data="pdvPage()"]', { state: 'attached' });

    const linhas = () => page.evaluate(() => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      return d.cart.map((i) => ({ id: i.productId, qty: i.qty }));
    });
    const add = (id: number, name: string, unit: string, qty: number) => page.evaluate(async ([id, name, unit, qty]) => {
      const d = (window as unknown as AlpineWindow).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      await d.add({ id, name, price_cents: 6500, unit }, qty);
    }, [id, name, unit, qty] as const);

    await add(sorvete.id, 'Sorvete self-service', 'kg', 0.222);
    await add(sorvete.id, 'Sorvete self-service', 'kg', 0.256);
    const peso = await linhas();
    reporter.check('duas pesagens do mesmo sorvete = 2 linhas', peso.length === 2, JSON.stringify(peso));
    reporter.check('pesos preservados (0,222 e 0,256)', peso[0]?.qty === 0.222 && peso[1]?.qty === 0.256, JSON.stringify(peso));

    await add(agua.id, 'Água 500ml', 'un', 1);
    await add(agua.id, 'Água 500ml', 'un', 1);
    const todas = await linhas();
    reporter.check('item por unidade continua somando (1 linha, qty 2)',
      todas.filter((l) => l.id === agua.id).length === 1 && todas.find((l) => l.id === agua.id)?.qty === 2, JSON.stringify(todas));
    await snap(page, SHOTS, 'carrinho');
  } catch (e) {
    reporter.check('execução sem exceção', false, e instanceof Error ? e.message : String(e));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}
main();
