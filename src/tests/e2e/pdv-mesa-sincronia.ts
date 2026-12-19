/**
 * QA E2E (Playwright) — PDV ↔ mesa.
 *
 * Cada seção reproduz um erro real encontrado na revisão do fluxo: venda presa no PDV
 * depois de cancelar a mesa, conta fechada com preço de fora, motivo do desconto perdido,
 * pedido do QR cobrado sem confirmação, total desatualizado, comanda repetida em várias
 * abas, produto desativado travando a conta e item anulado depois de pago.
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/pdv-mesa-sincronia.ts
 */
import { randomUUID } from 'node:crypto';
import type { Browser, Page } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import {
  Reporter, setupServer, openBrowser, newPage, snapDir, snap, teardown, api, loginApi, loginUi, unwrap,
  type E2EServer,
} from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3631);
const SHOTS = snapDir('e2e-pdv-mesa');
const PRECO = 1000;

interface Slot { comandaId: number | null; comandaEnded?: string | null; cart: unknown[]; payments: unknown[] }
interface SaleRow { total_cents: number; discount_reason: string | null }

async function main(): Promise<void> {
  const reporter = new Reporter('PDV ↔ mesa');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await setupServer({
      port: PORT,
      capabilities: [
        { key: 'comandas.mesas', module: 'comandas' },
        { key: 'comandas.pedido_qr', module: 'comandas' },
      ],
    });
    const base = server.base;
    const db = getSqlite();
    const admin = await loginApi(base);
    if (!admin) throw new Error('login admin falhou');
    const post = (route: string, body: unknown = {}, cookie = admin) =>
      api(base, route, { method: 'POST', body: JSON.stringify(body) }, cookie);
    const erro = async (r: Response) => ((await r.clone().json()) as { error?: string }).error ?? '';

    await post('/api/finance/cash/open', { openingCents: 10000 });
    const pix = (await unwrap<{ id: number; type: string }[]>(
      await api(base, '/api/store/payment-methods', {}, admin),
    )).find((m) => m.type === 'pix')!;
    const produto = async (name: string) => (await unwrap<{ id: number }>(
      await post('/api/commercial/products', { name, unit: 'un', priceCents: PRECO, trackStock: true }),
    )).id;
    const suco = await produto('Suco');
    const bolo = await produto('Bolo');

    let n = 0;
    const abrir = async (...itens: number[]) => {
      const table = await unwrap<{ id: number }>(await post('/api/comandas/tables', { label: `Mesa T${++n}` }));
      const c = await unwrap<{ id: number }>(await post('/api/comandas/comandas', { tableId: table.id }));
      const ids: number[] = [];
      for (const productId of itens) {
        ids.push((await unwrap<{ id: number }>(await post(`/api/comandas/comandas/${c.id}/items`, { productId, qty: 1 }))).id);
      }
      return { id: c.id, tableId: table.id, itens: ids };
    };
    const fechar = (id: number, amountCents: number, extra: object = {}, cookie = admin) =>
      post(`/api/comandas/comandas/${id}/close`, { payments: [{ methodId: pix.id, amountCents }], ...extra }, cookie);
    const venda = async (r: Response) => db
      .prepare('SELECT total_cents, discount_reason FROM sales WHERE id = ?')
      .get((await unwrap<{ saleId: number }>(r)).saleId) as SaleRow;
    const statusComanda = (id: number) =>
      (db.prepare('SELECT status FROM comandas WHERE id = ?').get(id) as { status: string }).status;
    const pedidoQr = (comandaId: number, itemId: number) => {
      const id = Number(db.prepare(
        "INSERT INTO qr_orders (order_uuid, comanda_id, status, uuid) VALUES (?, ?, 'pendente', ?)",
      ).run(randomUUID(), comandaId, randomUUID()).lastInsertRowid);
      db.prepare("UPDATE comanda_items SET qr_order_id = ?, origem = 'cliente_qr' WHERE id = ?").run(id, itemId);
      return id;
    };
    const statusQr = (id: number) =>
      (db.prepare('SELECT status FROM qr_orders WHERE id = ?').get(id) as { status: string }).status;

    reporter.section('Quem pode fechar e a que preço');
    {
      const senha = `Teste#${randomUUID().slice(0, 8)}A1`;
      await post('/api/users', { username: 'garcom.teste', name: 'Garçom', password: senha, roleSlug: 'garcom' });
      const garcom = await loginApi(base, 'garcom.teste', senha);
      reporter.check('garçom entra no sistema', !!garcom);
      const a = await abrir(suco);
      const negado = await fechar(a.id, PRECO, {}, garcom!);
      reporter.check('garçom não fecha a conta', negado.status === 403, String(negado.status));
      const barato = await fechar(a.id, 1, { items: [{ productId: suco, qty: 1, unitPriceCents: 1 }] });
      reporter.check('preço enviado de fora é ignorado', barato.status === 400, await erro(barato));
      const certo = await fechar(a.id, PRECO);
      reporter.check('fecha pelo preço da comanda', certo.ok && (await venda(certo)).total_cents === PRECO);
    }

    reporter.section('Motivo do desconto');
    {
      settingsRepository.set('pdv.desconto_exige_motivo', '1');
      const a = await abrir(suco);
      const sem = await fechar(a.id, PRECO - 100, { discountCents: 100 });
      reporter.check('sem motivo continua recusando', sem.status === 400 && /motivo/i.test(await erro(sem)));
      const com = await fechar(a.id, PRECO - 100, { discountCents: 100, discountReason: 'cortesia' });
      reporter.check('com motivo fecha e grava', com.ok && (await venda(com)).discount_reason === 'cortesia', String(com.status));
      settingsRepository.set('pdv.desconto_exige_motivo', '0');
    }

    reporter.section('Pedido do QR Code por confirmar');
    {
      const origem = await abrir(suco);
      const destino = await abrir(bolo);
      const qr = pedidoQr(origem.id, origem.itens[0]);
      await post(`/api/comandas/comandas/${destino.id}/merge`, { sourceComandaId: origem.id });
      const c = await unwrap<{ qr_pending: { id: number }[] }>(
        await api(base, `/api/comandas/comandas/${destino.id}`, {}, admin));
      reporter.check('unir mesas leva o pedido pendente', c.qr_pending.some((q) => q.id === qr));
      const dividir = await post(`/api/comandas/comandas/${destino.id}/split`, { itemIds: origem.itens });
      reporter.check('não divide item sem confirmação', dividir.status === 400, await erro(dividir));
      const antes = await fechar(destino.id, PRECO * 2);
      reporter.check('não fecha antes de confirmar', antes.status === 400 && /QR/.test(await erro(antes)));
      await post(`/api/comandas/comandas/${destino.id}/qr-orders/confirm`);
      reporter.check('confirmado, fecha', statusQr(qr) === 'confirmado' && (await fechar(destino.id, PRECO * 2)).ok);

      const b = await abrir(suco);
      const qr2 = pedidoQr(b.id, b.itens[0]);
      await post(`/api/comandas/comandas/${b.id}/cancel`);
      reporter.check('cancelar a conta encerra o pedido', statusQr(qr2) === 'recusado' && statusComanda(b.id) === 'cancelada');
    }

    reporter.section('Produto fora do catálogo');
    {
      const p1 = await produto('Torta antiga');
      const p2 = await produto('Torta excluída');
      const a = await abrir(p1, p2);
      db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(p1);
      db.prepare("UPDATE products SET active = 0, deleted_at = datetime('now') WHERE id = ?").run(p2);
      const novo = await post(`/api/comandas/comandas/${a.id}/items`, { productId: p1, qty: 1 });
      reporter.check('não lança produto desativado', novo.status === 400, await erro(novo));
      const r = await fechar(a.id, PRECO * 2);
      reporter.check('conta com produto já servido fecha', r.ok, r.ok ? '' : await erro(r));
      const direta = await post('/api/store/sales', {
        items: [{ productId: p1, qty: 1 }], payments: [{ methodId: pix.id, amountCents: PRECO }],
      });
      reporter.check('venda direta segue recusando desativado', direta.status === 400);
    }

    reporter.section('Item de conta paga');
    {
      const a = await abrir(suco);
      await fechar(a.id, PRECO);
      const r = await api(base, `/api/comandas/comandas/${a.id}/items/${a.itens[0]}`, { method: 'DELETE' }, admin);
      reporter.check('não anula depois de pago', r.status === 400, await erro(r));
    }

    // ─── Tela do PDV ───
    browser = await openBrowser();
    const page: Page = await newPage(browser);
    const errosJs: string[] = [];
    page.on('pageerror', (e) => errosJs.push(e.message));
    await loginUi(page, base);
    const slots = () => page.evaluate(() => {
      const ls = (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage;
      return (JSON.parse(ls.getItem('kuruk:pdv:slots') ?? '{"slots":[]}') as { slots: unknown[] }).slots;
    }) as Promise<Slot[]>;
    const pdv = async (id?: number) => {
      await page.goto(`${base}/app/store/pdv${id ? `?comandaId=${id}` : ''}`, { waitUntil: 'load' });
      await page.waitForTimeout(900);
    };
    // O mesmo gatilho de voltar para a janela do PDV, sem esperar o intervalo.
    const voltarAoPdv = async () => {
      await page.evaluate(() => {
        const g = globalThis as unknown as { dispatchEvent(e: unknown): void; Event: new (t: string) => unknown };
        g.dispatchEvent(new g.Event('focus'));
      });
      await page.waitForTimeout(600);
    };
    const aviso = page.locator('.pdv-comanda-ended');

    reporter.section('Mesma comanda aberta de novo');
    const a = await abrir(suco);
    await pdv(a.id); await pdv(a.id); await pdv(a.id);
    reporter.check('fica uma aba só', (await slots()).filter((s) => s.comandaId === a.id).length === 1);

    reporter.section('A mesa muda com o PDV aberto');
    await post(`/api/comandas/comandas/${a.id}/items`, { productId: bolo, qty: 1 });
    await voltarAoPdv();
    reporter.check('item novo aparece no PDV', (await slots())[0].cart.length === 2);
    await page.locator('.pdv-comanda-banner button:has-text("Adicionar produtos")').click();
    await page.locator('dialog[open] .prod-card:has-text("Suco"), dialog[open] .pdv-result:has-text("Suco")')
      .filter({ visible: true }).first().click();
    await page.waitForTimeout(900);
    const naMesa = await unwrap<{ items: unknown[] }>(await api(base, `/api/comandas/comandas/${a.id}`, {}, admin));
    reporter.check('item lançado no PDV vai para a mesa', naMesa.items.length === 3 && (await slots())[0].cart.length === 3,
      `mesa=${naMesa.items.length}`);

    reporter.section('Mesa cancelada com a venda no PDV');
    await post(`/api/comandas/comandas/${a.id}/cancel`);
    await voltarAoPdv();
    reporter.check('PDV avisa que a comanda foi cancelada', await aviso.isVisible());
    await snap(page, SHOTS, 'comanda-cancelada');
    await pdv();
    reporter.check('aviso continua depois de recarregar', await aviso.isVisible());
    await aviso.locator('button:has-text("Vender mesmo assim")').click();
    await page.waitForTimeout(500);
    const livre = (await slots())[0];
    reporter.check('vira venda comum com os itens', !livre.comandaId && livre.cart.length === 3 && !(await aviso.isVisible()));

    const b = await abrir(suco);
    await pdv(b.id);
    await post(`/api/comandas/comandas/${b.id}/cancel`);
    await voltarAoPdv();
    await aviso.locator('button:has-text("Descartar")').click();
    await page.waitForTimeout(400);
    reporter.check('descartar libera o PDV', !(await slots()).some((s) => s.comandaId === b.id) && !(await aviso.isVisible()));

    reporter.section('Conta paga em outro caixa');
    const c = await abrir(suco);
    await pdv(c.id);
    await fechar(c.id, PRECO);
    await voltarAoPdv();
    reporter.check('sai do PDV sozinha', !(await slots()).some((s) => s.comandaId === c.id));
    reporter.check('sem erros de JavaScript', errosJs.length === 0, errosJs.join(' | '));
  } catch (e) {
    console.error('[e2e-pdv-mesa] erro fatal:', e);
    reporter.check('execução sem exceção', false, (e as Error).message);
  } finally {
    if (server) await teardown(server.server, browser);
  }

  reporter.finish();
}

void main();
