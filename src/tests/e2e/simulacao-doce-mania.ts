/**
 * Simulação — um dia inteiro da sorveteria Doce Mania.
 *
 * Sorvete e açaí por quilo, pastel e lanche com ficha técnica, combo, açaí com complementos,
 * salgadinho e balas (unidade e a granel), no balcão e nas mesas, com cada cargo usando o
 * próprio acesso. O teste mantém as próprias contas de gaveta, faturamento e estoque e, no
 * fim do dia, confere com as do sistema.
 *
 * Uso:
 *   node scripts/test-isolated.js src/tests/e2e/simulacao-doce-mania.ts
 *
 * KURUK_SIM_OUT=<arquivo.db> guarda uma cópia do banco do dia (para abrir a loja pronta).
 */
import { randomUUID } from 'node:crypto';
import { getSqlite } from '../../core/database/connection';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import type { Browser } from 'playwright';
import {
  Reporter, setupServer, teardown, api, loginApi, loginUi, openBrowser, newPage, snap, snapDir, type E2EServer,
} from './harness';

const SHOTS = snapDir('simulacao-doce-mania');
const PORT = Number(process.env.KURUK_PORT ?? 3633);

interface Res<T> { ok: boolean; status: number; data: T; error: string }
interface Item { productId: number; qty: number; notes?: string; lineGroupUuid?: string }
interface Pagamento { methodId: number; amountCents: number; receivedCents?: number }

const reais = (c: number): string => `R$ ${(c / 100).toFixed(2)}`;

async function main(): Promise<void> {
  const reporter = new Reporter('Simulação Doce Mania');
  const check = reporter.check.bind(reporter);
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await setupServer({
      port: PORT,
      capabilities: [
        { key: 'comandas.mesas', module: 'comandas' },
        { key: 'commercial.complementos', module: 'commercial' },
        { key: 'commercial.kits', module: 'commercial' },
        { key: 'commercial.producao', module: 'commercial' },
        { key: 'foodservice.cozinha', module: 'foodservice' },
      ],
    });
    const base = server.base;
    const db = getSqlite();
    const one = <T>(sql: string, ...p: unknown[]): T => db.prepare(sql).get(...p) as T;
    const chamar = async <T = { id: number }>(quem: string, method: string, route: string, body?: unknown): Promise<Res<T>> => {
      const r = await api(base, `/api${route}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, quem);
      const j = (await r.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: string };
      return { ok: r.ok && j.success !== false, status: r.status, data: (j.data ?? j) as T, error: j.error ?? '' };
    };
    /** Passo que precisa dar certo para o dia seguir: a falha aparece com o motivo do sistema. */
    const precisa = async <T = { id: number }>(quem: string, method: string, route: string, body?: unknown): Promise<T> => {
      const r = await chamar<T>(quem, method, route, body);
      if (!r.ok) throw new Error(`${method} ${route} → ${r.status} ${r.error}`);
      return r.data;
    };

    // Contas do próprio teste.
    const certo = { gaveta: 0, vendas: 0, qtdVendas: 0, devolvido: 0, custo: 0, estoque: new Map<number, number>() };

    reporter.section('Equipe e cardápio');
    const dono = (await loginApi(base))!;
    settingsRepository.set('company.name', 'Doce Mania');
    const senha = `Doce#${randomUUID().slice(0, 8)}A1`;
    const entrar = async (cargo: string): Promise<string> => {
      await precisa(dono, 'POST', '/users', { username: `${cargo}.doce`, name: cargo, password: senha, roleSlug: cargo });
      const c = await loginApi(base, `${cargo}.doce`, senha);
      check(`${cargo} entra com o próprio acesso`, !!c);
      return c!;
    };
    const gerente = await entrar('gerente');
    const caixa = await entrar('caixa');
    const garcom = await entrar('garcom');
    const cozinha = await entrar('cozinha');
    const estoquista = await entrar('estoquista');

    const cats: Record<string, number> = {};
    for (const name of ['Sorvetes', 'Açaí', 'Pastéis', 'Lanches', 'Salgadinhos', 'Balas', 'Bebidas', 'Insumos']) {
      cats[name] = (await precisa(dono, 'POST', '/commercial/categories', { name })).id;
    }
    const produto = async (name: string, cat: string, priceCents: number, extra: Record<string, unknown> = {}): Promise<number> =>
      (await precisa(dono, 'POST', '/commercial/products', {
        name, categoryId: cats[cat], priceCents, unit: 'un', trackStock: true, ...extra,
      })).id;
    const P = {
      sorvete: await produto('Sorvete por quilo', 'Sorvetes', 6990, { unit: 'kg', costCents: 2200 }),
      casquinha: await produto('Casquinha 1 bola', 'Sorvetes', 800, { costCents: 250 }),
      acaiKg: await produto('Açaí por quilo', 'Açaí', 5990, { unit: 'kg', costCents: 1800 }),
      acai: await produto('Açaí 500ml', 'Açaí', 2200, { costCents: 700, description: 'Açaí com banana e leite condensado' }),
      granola: await produto('Granola', 'Açaí', 300, { costCents: 50 }),
      leite: await produto('Leite em pó', 'Açaí', 300, { costCents: 60, productType: 'complemento' }),
      avela: await produto('Creme de avelã', 'Açaí', 600, { costCents: 200 }),
      massa: await produto('Massa de pastel', 'Insumos', 0, { costCents: 80 }),
      carne: await produto('Carne moída', 'Insumos', 0, { unit: 'kg', costCents: 3200 }),
      pao: await produto('Pão de hambúrguer', 'Insumos', 0, { costCents: 90 }),
      pastel: await produto('Pastel de carne', 'Pastéis', 1000, { productType: 'produzido', trackStock: false }),
      xsalada: await produto('X-Salada', 'Lanches', 1890, { productType: 'produzido', trackStock: false, description: 'Pão, carne, queijo, alface e tomate' }),
      salgadinho: await produto('Salgadinho 100g', 'Salgadinhos', 750, { costCents: 380, barcode: '7891000100103' }),
      bala: await produto('Bala de goma', 'Balas', 25, { costCents: 8 }),
      granel: await produto('Bala a granel', 'Balas', 5, { unit: 'g', costCents: 2 }),
      refri: await produto('Refrigerante lata', 'Bebidas', 600, { costCents: 280 }),
      combo: await produto('Combo pastel + refri', 'Pastéis', 1450, { productType: 'combo', trackStock: false }),
    };
    const receita = (id: number, inputProductId: number, qty: number) =>
      precisa(dono, 'POST', `/commercial/products/${id}/recipe-items`, { inputProductId, qty });
    await receita(P.pastel, P.massa, 1);
    await receita(P.pastel, P.carne, 0.08);
    await receita(P.xsalada, P.pao, 1);
    await receita(P.xsalada, P.carne, 0.12);
    for (const componentProductId of [P.pastel, P.refri]) {
      await precisa(dono, 'POST', `/commercial/products/${P.combo}/kit-items`, { componentProductId, qty: 1 });
    }
    const gratis = (await precisa(dono, 'POST', '/commercial/complement-groups', { name: 'Acompanhamentos', minSelect: 0, maxSelect: 3 })).id;
    const pagos = (await precisa(dono, 'POST', '/commercial/complement-groups', { name: 'Adicionais', minSelect: 0 })).id;
    for (const productId of [P.granola, P.leite]) {
      await precisa(dono, 'POST', `/commercial/complement-groups/${gratis}/items`, { productId, priceOverrideCents: 0 });
    }
    await precisa(dono, 'POST', `/commercial/complement-groups/${pagos}/items`, { productId: P.avela, priceOverrideCents: 500 });
    for (const groupId of [gratis, pagos]) await precisa(dono, 'POST', `/commercial/products/${P.acai}/complement-groups`, { groupId });
    for (const [productId, station] of [[P.pastel, 'Fritadeira'], [P.xsalada, 'Chapa'], [P.acai, 'Açaí']] as const) {
      await precisa(dono, 'POST', '/foodservice/kitchen-routing', { productId, station, estimatedMinutes: 8 });
    }
    const mesas: number[] = [];
    for (let n = 1; n <= 8; n++) mesas.push((await precisa(dono, 'POST', '/comandas/tables', { label: `Mesa ${n}` })).id);
    check('cardápio, combo, fichas e mesas cadastrados', mesas.length === 8);

    // O que sai do estoque a cada venda, calculado à mão e não pelo sistema.
    const insumos: Record<number, [number, number][]> = {
      [P.pastel]: [[P.massa, 1], [P.carne, 0.08]],
      [P.xsalada]: [[P.pao, 1], [P.carne, 0.12]],
      [P.combo]: [[P.refri, 1], [P.massa, 1], [P.carne, 0.08]],
    };
    const semSaldoProprio = new Set([P.pastel, P.xsalada, P.combo]);
    const custoPorId = new Map<number, number>();
    const consumir = (itens: { productId: number; qty: number }[], sinal = 1): void => {
      const sai = (id: number, qty: number) => {
        certo.custo += (custoPorId.get(id) ?? 0) * qty * sinal;
        certo.estoque.set(id, (certo.estoque.get(id) ?? 0) - qty * sinal);
      };
      for (const i of itens) {
        if (!semSaldoProprio.has(i.productId)) sai(i.productId, i.qty);
        for (const [insumo, q] of insumos[i.productId] ?? []) sai(insumo, q * i.qty);
      }
    };
    const conferirEstoque = (quando: string): void => {
      const erros: string[] = [];
      for (const [id, qty] of certo.estoque) {
        const p = one<{ name: string; stock_qty: number }>('SELECT name, stock_qty FROM products WHERE id = ?', id);
        if (Math.abs(p.stock_qty - qty) > 1e-6) erros.push(`${p.name}: sistema ${p.stock_qty}, certo ${Math.round(qty * 1e6) / 1e6}`);
        // Realinha, para o próximo trecho apontar só erro novo.
        certo.estoque.set(id, p.stock_qty);
      }
      check(`estoque certo ${quando}`, !erros.length, erros.join(' | '));
    };
    const conferirGaveta = (quando: string): void => {
      const { v } = one<{ v: number }>(
        `SELECT COALESCE(SUM(CASE direction WHEN 'entrada' THEN amount_cents ELSE -amount_cents END), 0) AS v
           FROM cash_movements WHERE register_id = (SELECT id FROM cash_registers WHERE status = 'aberto')`);
      check(`gaveta certa ${quando}`, v === certo.gaveta, `sistema ${reais(v)}, certo ${reais(certo.gaveta)}`);
      certo.gaveta = v;
    };
    const metodos = await precisa<{ id: number; type: string }[]>(caixa, 'GET', '/store/payment-methods');
    const M = (type: string): number => metodos.find((m) => m.type === type)!.id;

    reporter.section('09h — abertura e chegada da mercadoria');
    const semCaixa = await chamar(caixa, 'POST', '/store/sales', {
      items: [{ productId: P.bala, qty: 1 }], payments: [{ methodId: M('pix'), amountCents: 25 }],
    });
    check('não vende com o caixa fechado', !semCaixa.ok && /caixa/i.test(semCaixa.error), semCaixa.error);
    await precisa(caixa, 'POST', '/finance/cash/open', { openingCents: 20000 });
    certo.gaveta = 20000;
    const fornecedor = await precisa(estoquista, 'POST', '/commercial/suppliers', { name: 'Distribuidora Gelada' });
    const compra: [number, number, number][] = [
      [P.sorvete, 12.5, 2200], [P.acaiKg, 8.25, 1800], [P.casquinha, 100, 250], [P.acai, 60, 700], [P.granola, 80, 50],
      [P.avela, 40, 200], [P.massa, 100, 80], [P.carne, 10, 3200], [P.pao, 50, 90],
      [P.salgadinho, 48, 380], [P.bala, 1000, 8], [P.granel, 5000, 2], [P.refri, 72, 280],
    ];
    await precisa(estoquista, 'POST', '/commercial/purchases', {
      supplierId: fornecedor.id, status: 'recebida',
      items: compra.map(([productId, qty, unitCostCents]) => ({ productId, qty, unitCostCents })),
    });
    for (const [id, qty, custo] of compra) { certo.estoque.set(id, qty); custoPorId.set(id, custo); }
    custoPorId.set(P.leite, 60);
    conferirEstoque('depois da compra (com quilo quebrado)');

    const vender = async (
      nome: string, items: Item[], totalCents: number, pagamentos?: Pagamento[], extra: Record<string, unknown> = {},
    ): Promise<number> => {
      const payments = pagamentos ?? [{ methodId: M('pix'), amountCents: totalCents }];
      const r = await chamar(caixa, 'POST', '/store/sales', { items, payments, clientRequestId: randomUUID(), ...extra });
      check(nome, r.ok, r.ok ? reais(totalCents) : r.error);
      if (!r.ok) return 0;
      consumir(items);
      certo.vendas += totalCents;
      certo.qtdVendas++;
      for (const p of payments) if (p.methodId === M('dinheiro')) certo.gaveta += p.amountCents;
      return r.data.id;
    };
    const tickets = (tipo: 'sale' | 'comanda', id: number) => db.prepare(
      `SELECT i.product_name AS nome, i.qty, i.complements FROM kitchen_ticket_items i JOIN kitchen_tickets t ON t.id = i.ticket_id
        WHERE t.source_type = ? AND t.source_id = ? AND i.deleted_at IS NULL AND t.status <> 'cancelado'`,
    ).all(tipo, id) as { nome: string; qty: number; complements: string | null }[];
    const acaiMontado = (): Item[] => {
      const lineGroupUuid = randomUUID();
      return [P.acai, P.granola, P.avela].map((productId) => ({ productId, qty: 1, lineGroupUuid }));
    };

    reporter.section('10h — balcão');
    // 0,347 kg × R$ 69,90 = 24,2553 → R$ 24,26.
    const vSorvete = await vender('sorvete de 347 g em dinheiro', [{ productId: P.sorvete, qty: 0.347 }], 2426,
      [{ methodId: M('dinheiro'), amountCents: 2426, receivedCents: 5000 }]);
    check('troco certo para R$ 50', one<{ c: number }>('SELECT change_cents AS c FROM sales WHERE id = ?', vSorvete)?.c === 2574);
    await vender('duas pesagens na mesma venda', [{ productId: P.sorvete, qty: 0.215 }, { productId: P.sorvete, qty: 0.48 }], 1503 + 3355);
    await vender('10 balas e 137 g a granel', [{ productId: P.bala, qty: 10 }, { productId: P.granel, qty: 137 }], 250 + 685,
      [{ methodId: M('dinheiro'), amountCents: 935, receivedCents: 1000 }]);
    const lido = await chamar(caixa, 'GET', '/commercial/products/by-barcode/7891000100103');
    check('leitor acha o salgadinho', lido.ok && lido.data.id === P.salgadinho, lido.error);
    await vender('salgadinho e refri, parte pix e parte dinheiro', [{ productId: P.salgadinho, qty: 2 }, { productId: P.refri, qty: 1 }], 2100,
      [{ methodId: M('pix'), amountCents: 1100 }, { methodId: M('dinheiro'), amountCents: 1000, receivedCents: 1000 }]);
    const vAcai = await vender('açaí com granola grátis e creme de avelã', acaiMontado(), 2700);
    check('cozinha vê os complementos do açaí', /Granola.*avelã/.test(tickets('sale', vAcai)[0]?.complements ?? ''), JSON.stringify(tickets('sale', vAcai)));
    const vPastel = await vender('3 pastéis (ficha técnica)', [{ productId: P.pastel, qty: 3 }], 3000);
    conferirEstoque('depois do balcão');
    const vCombo = await vender('2 combos pastel + refri', [{ productId: P.combo, qty: 2 }], 2900);
    check('cozinha recebe os pastéis do combo', tickets('sale', vCombo).some((t) => /^Pastel/.test(t.nome) && t.qty === 2), JSON.stringify(tickets('sale', vCombo)));
    await precisa(caixa, 'POST', '/store/kitchen/send', { draftId: 777, items: [{ productId: P.combo, name: 'Combo', qty: 1 }] });
    check('combo enviado à cozinha antes de pagar', tickets('sale', -777).some((t) => /^Pastel/.test(t.nome)), JSON.stringify(tickets('sale', -777)));
    conferirEstoque('depois do combo (massa e carne também saem)');
    conferirGaveta('depois do balcão');

    reporter.section('12h — mesas');
    const abrir = async (mesa: number) => (await precisa(garcom, 'POST', '/comandas/comandas', { tableId: mesas[mesa - 1] })).id;
    const lancar = async (c: number, item: Item) => (await precisa(garcom, 'POST', `/comandas/comandas/${c}/items`, item)).id;
    const cozinhar = (c: number) => chamar(garcom, 'POST', `/comandas/comandas/${c}/enviar-cozinha`, {});
    const fechar = async (nome: string, c: number, totalCents: number, tipo = 'pix', desconto?: { discountCents: number; discountReason: string }) => {
      const itens = db.prepare(
        `SELECT product_id AS productId, qty, unit_price_cents AS preco FROM comanda_items
          WHERE comanda_id = ? AND voided_at IS NULL AND deleted_at IS NULL`,
      ).all(c) as { productId: number; qty: number; preco: number }[];
      const total = itens.reduce((s, i) => s + Math.round(i.preco * i.qty), 0);
      check(`${nome}: total da mesa`, total === totalCents, `sistema ${reais(total)}, certo ${reais(totalCents)}`);
      const amountCents = totalCents - (desconto?.discountCents ?? 0);
      const r = await chamar(desconto ? gerente : caixa, 'POST', `/comandas/comandas/${c}/close`, {
        payments: [{ methodId: M(tipo), amountCents }], clientRequestId: randomUUID(), ...desconto,
      });
      check(`${nome}: fecha a conta`, r.ok, r.ok ? reais(amountCents) : r.error);
      if (!r.ok) return;
      consumir(itens);
      certo.vendas += amountCents;
      certo.qtdVendas++;
      if (tipo === 'dinheiro') certo.gaveta += amountCents;
    };

    // Mesa 1: lanche, açaí montado e sorvete pesado.
    const c1 = await abrir(1);
    const x1 = await lancar(c1, { productId: P.xsalada, qty: 3, notes: '1x Sem tomate' });
    const a1: number[] = [];
    for (const i of acaiMontado()) a1.push(await lancar(c1, i));
    await lancar(c1, { productId: P.sorvete, qty: 0.412 });
    await cozinhar(c1);
    const naCozinha = (nome: RegExp) => tickets('comanda', c1).find((t) => nome.test(t.nome));
    check('cozinha recebe lanche e açaí, sem o sorvete', tickets('comanda', c1).length === 2, tickets('comanda', c1).map((t) => t.nome).join(', '));
    await precisa(garcom, 'PUT', `/comandas/comandas/${c1}/items/${x1}/qty`, { qty: 2 });
    check('lanche de 3 para 2 muda na cozinha', naCozinha(/X-Salada/)?.qty === 2);
    await precisa(garcom, 'DELETE', `/comandas/comandas/${c1}/items/${a1[1]}`);
    check('tirar a granola muda na cozinha', naCozinha(/Açaí/)?.complements === 'Creme de avelã', String(naCozinha(/Açaí/)?.complements));

    // Mesa 2: a fritadeira precisa saber do pastel que vem dentro do combo.
    const c2 = await abrir(2);
    const i2 = await lancar(c2, { productId: P.combo, qty: 1 });
    const envio = await cozinhar(c2);
    check('combo na mesa: cozinha recebe o pastel', tickets('comanda', c2).some((t) => /^Pastel/.test(t.nome)),
      `${envio.error} ${JSON.stringify(tickets('comanda', c2))}`);
    await cozinhar(c2);
    check('enviar de novo não duplica', tickets('comanda', c2).length === 1, String(tickets('comanda', c2).length));
    await precisa(garcom, 'PUT', `/comandas/comandas/${c2}/items/${i2}/qty`, { qty: 2 });
    check('2 combos viram 2 pastéis na cozinha', tickets('comanda', c2)[0]?.qty === 2, JSON.stringify(tickets('comanda', c2)));

    const fila = await precisa<{ id: number }[]>(cozinha, 'GET', '/foodservice/kitchen/tickets');
    for (const status of ['preparo', 'pronto', 'entregue']) {
      for (const t of fila) await precisa(cozinha, 'PUT', `/foodservice/kitchen/tickets/${t.id}/status`, { status });
    }
    const naFila = one<{ n: number }>("SELECT COUNT(*) AS n FROM kitchen_tickets WHERE status IN ('pendente','preparo','pronto')").n;
    check('cozinha esvazia a fila', naFila === 0, String(naFila));
    // 0,412 kg × R$ 69,90 = 28,7988 → R$ 28,80.
    await fechar('mesa 1', c1, 1890 * 2 + 2200 + 500 + 2880, 'dinheiro');
    await fechar('mesa 2', c2, 2900, 'debito');
    conferirEstoque('depois das mesas 1 e 2');

    // Mesa 3 muda para a 4, a 5 se junta e uma pessoa paga separado.
    const c3 = await abrir(3);
    const p3 = await lancar(c3, { productId: P.pastel, qty: 2 });
    await lancar(c3, { productId: P.refri, qty: 2 });
    await precisa(garcom, 'POST', `/comandas/comandas/${c3}/transfer`, { tableId: mesas[3] });
    const c5 = await abrir(5);
    await lancar(c5, { productId: P.casquinha, qty: 3 });
    await precisa(garcom, 'POST', `/comandas/comandas/${c3}/merge`, { sourceComandaId: c5 });
    await precisa(garcom, 'POST', `/comandas/comandas/${c3}/split`, { itemIds: [p3] });
    const separada = one<{ id: number }>('SELECT comanda_id AS id FROM comanda_items WHERE id = ?', p3).id;
    await fechar('conta separada', separada, 2000, 'credito');
    await fechar('mesas unidas, com desconto', c3, 1200 + 2400, 'dinheiro', { discountCents: 100, discountReason: 'cliente da casa' });

    // Mesa 6 desiste; mesa 7 pesa de novo.
    const c6 = await abrir(6);
    await lancar(c6, { productId: P.acaiKg, qty: 0.6 });
    await precisa(garcom, 'POST', `/comandas/comandas/${c6}/cancel`, {});
    const c7 = await abrir(7);
    const kg = await lancar(c7, { productId: P.acaiKg, qty: 0.35 });
    await precisa(garcom, 'PUT', `/comandas/comandas/${c7}/items/${kg}/qty`, { qty: 0.3255 });
    // 0,326 kg × R$ 59,90 = 19,5274 → R$ 19,53.
    await fechar('açaí com peso corrigido', c7, 1953);
    const livres = one<{ n: number }>("SELECT COUNT(*) AS n FROM store_tables WHERE status = 'livre' AND deleted_at IS NULL").n;
    check('todas as mesas ficam livres', livres === 8, String(livres));
    conferirEstoque('depois de transferir, unir, dividir e cancelar');
    conferirGaveta('depois das mesas');

    reporter.section('13h — as telas de verdade');
    browser = await openBrowser();
    const page = await newPage(browser);
    const errosJs: string[] = [];
    page.on('pageerror', (e) => errosJs.push(e.message));
    await loginUi(page, base);
    // Duas pesagens de 335 g: 23,4165 cada. Arredondando por linha dá R$ 46,84 (e não 46,83).
    const c8 = await abrir(8);
    for (let n = 0; n < 2; n++) await lancar(c8, { productId: P.sorvete, qty: 0.335 });
    await lancar(c8, { productId: P.combo, qty: 1, notes: 'Bem frito' });
    const TOTAL8 = 2342 * 2 + 1450;
    const valor = (TOTAL8 / 100).toFixed(2).replace('.', ',');
    await page.goto(`${base}/app/comandas/mesas`, { waitUntil: 'load' });
    await page.locator(`text=${valor}`).first().waitFor({ timeout: 8000 }).catch(() => undefined);
    check('grade de mesas mostra o total certo', await page.locator(`text=${valor}`).count() > 0, valor);
    await snap(page, SHOTS, 'mesas');
    await page.goto(`${base}/app/comandas/mesas/${c8}`, { waitUntil: 'load' });
    await page.locator('.comanda-total strong').waitFor();
    const totalTela = await page.locator('.comanda-total strong').innerText();
    check('mesa mostra o mesmo total do caixa', totalTela.includes(valor), totalTela);
    await page.locator('.dock-kitchen').click();
    await page.waitForURL(/comandas\/mesas$/, { timeout: 8000 });
    check('botão da cozinha envia o pastel do combo', tickets('comanda', c8).length === 1, JSON.stringify(tickets('comanda', c8)));
    await page.goto(`${base}/app/comandas/mesas/${c8}`, { waitUntil: 'load' });
    await page.locator('.kitchen-tag.sent:visible').first().waitFor();
    await page.waitForTimeout(800);
    await snap(page, SHOTS, 'comanda');
    await page.goto(`${base}/app/foodservice/cozinha`, { waitUntil: 'load' });
    await page.locator('.kds-item-notes').first().waitFor({ timeout: 8000 });
    await snap(page, SHOTS, 'cozinha');
    await page.goto(`${base}/app/comandas/mesas/${c8}`, { waitUntil: 'load' });
    await page.locator('.dock-close').click();
    await page.locator('dialog[open] button', { hasText: 'Ir para o PDV' }).click();
    await page.waitForURL(/pdv/, { timeout: 8000 });
    await page.locator(`text=${valor}`).first().waitFor({ timeout: 8000 });
    check('PDV recebe a mesa com o mesmo total', true, valor);
    await snap(page, SHOTS, 'pdv');
    await fechar('sorvete pesado duas vezes', c8, TOTAL8);
    conferirEstoque('depois de usar as telas');

    reporter.section('15h — fiado, devoluções e cancelamento');
    const cliente = await precisa(caixa, 'POST', '/commercial/customers', { name: 'Dona Lúcia' });
    const vFiado = await vender('festa no fiado (50 casquinhas)', [{ productId: P.casquinha, qty: 50 }], 40000,
      [{ methodId: M('prazo'), amountCents: 40000 }], { customerId: cliente.id });
    const conta = one<{ id: number; amount_cents: number }>('SELECT id, amount_cents FROM receivables WHERE sale_id = ?', vFiado);
    check('fiado vira conta a receber', conta?.amount_cents === 40000);
    const recebe = await chamar(gerente, 'POST', `/finance/receivables/${conta.id}/settle`, {
      payments: [{ paymentMethodId: M('dinheiro'), amountCents: 15000 }],
    });
    check('recebe parte do fiado em dinheiro', recebe.ok, recebe.error);
    if (recebe.ok) certo.gaveta += 15000;
    const { v: devendo } = one<{ v: number }>(
      "SELECT COALESCE(SUM(amount_cents), 0) AS v FROM receivables WHERE customer_id = ? AND status = 'aberta' AND deleted_at IS NULL", cliente.id);
    check('fica devendo só o resto', devendo === 25000, reais(devendo));
    conferirGaveta('depois do fiado');

    const devolver = async (nome: string, saleId: number, items: Item[], valor: number, volta: Item[]) => {
      const r = await chamar<{ totalCents: number }>(caixa, 'POST', `/store/sales/${saleId}/return`, { items, refundMethod: 'dinheiro' });
      check(nome, r.ok && r.data.totalCents === valor, r.ok ? `sistema ${reais(r.data.totalCents)}, certo ${reais(valor)}` : r.error);
      if (!r.ok) return;
      certo.gaveta -= r.data.totalCents;
      certo.devolvido += r.data.totalCents;
      consumir(volta, -1);
    };
    await devolver('devolve 1 de 3 pastéis', vPastel, [{ productId: P.pastel, qty: 1 }], 1000, [{ productId: P.pastel, qty: 1 }]);
    conferirEstoque('depois de devolver o pastel');
    await devolver('devolve 1 combo', vCombo, [{ productId: P.combo, qty: 1 }], 1450, [{ productId: P.combo, qty: 1 }]);
    conferirEstoque('depois de devolver o combo');
    const peca = await chamar(caixa, 'POST', `/store/sales/${vCombo}/return`, { items: [{ productId: P.refri, qty: 1 }], refundMethod: 'nenhum' });
    check('peça do combo não volta sozinha ao estoque', !peca.ok, peca.ok ? 'aceitou' : peca.error);
    conferirEstoque('depois de tentar devolver a peça do combo');
    await devolver('devolve o açaí montado inteiro', vAcai, acaiMontado(), 2700, acaiMontado());
    conferirEstoque('depois de devolver o açaí (granola grátis junto)');

    const vErrada = await vender('venda lançada errada', [{ productId: P.combo, qty: 1 }, { productId: P.sorvete, qty: 0.5 }], 1450 + 3495,
      [{ methodId: M('dinheiro'), amountCents: 4945 }]);
    const semPermissao = await chamar(caixa, 'POST', `/store/sales/${vErrada}/cancel`, {});
    check('caixa não cancela sozinho', semPermissao.status === 403, String(semPermissao.status));
    const cancela = await chamar(gerente, 'POST', `/store/sales/${vErrada}/cancel`, {});
    check('gerente cancela', cancela.ok, cancela.error);
    if (cancela.ok) {
      consumir([{ productId: P.combo, qty: 1 }, { productId: P.sorvete, qty: 0.5 }], -1);
      certo.vendas -= 4945;
      certo.qtdVendas--;
      certo.gaveta -= 4945;
    }
    conferirEstoque('depois do cancelamento');
    conferirGaveta('depois das devoluções e do cancelamento');

    reporter.section('22h — fechamento');
    await precisa(caixa, 'POST', '/finance/cash/movement', { type: 'suprimento', amountCents: 5000, description: 'Troco' });
    await precisa(caixa, 'POST', '/finance/cash/movement', { type: 'sangria', amountCents: 10000, description: 'Gás' });
    certo.gaveta -= 5000;
    const demais = await chamar(caixa, 'POST', '/finance/cash/movement', { type: 'sangria', amountCents: 99_999_900 });
    check('não tira mais do que há na gaveta', !demais.ok, demais.error);
    const registro = one<{ id: number }>("SELECT id FROM cash_registers WHERE status = 'aberto'").id;
    const fecho = await precisa<{ expected: number; difference: number }>(caixa, 'POST', '/finance/cash/close', { countedCents: certo.gaveta });
    check('caixa fecha sem diferença', fecho.difference === 0, `esperado ${reais(fecho.expected)}, contado ${reais(certo.gaveta)}`);
    const rel = await precisa<{ totals: { vendas: number; total_cents: number; returned_cents: number }; byPayment: { total_cents: number }[] }>(
      gerente, 'GET', `/store/reports/cash-register/${registro}`);
    check('relatório tem o faturamento do dia', rel.totals.total_cents === certo.vendas && rel.totals.vendas === certo.qtdVendas,
      `sistema ${rel.totals.vendas} vendas, ${reais(rel.totals.total_cents)}; certo ${certo.qtdVendas} vendas, ${reais(certo.vendas)}`);
    check('relatório mostra o que foi devolvido', rel.totals.returned_cents === certo.devolvido,
      `sistema ${reais(rel.totals.returned_cents)}, certo ${reais(certo.devolvido)}`);
    check('formas de pagamento somam o total', rel.byPayment.reduce((s, p) => s + p.total_cents, 0) === rel.totals.total_cents);
    await page.goto(`${base}/app/finance/caixa/${registro}/relatorio`, { waitUntil: 'load' });
    check('relatório impresso traz as devoluções', await page.locator('text=Vendido menos devoluções').count() === 1);
    await snap(page, SHOTS, 'relatorio-caixa');
    for (const tela of ['store/vendas', 'commercial/produtos', 'commercial/lotes', 'finance/caixa', 'finance/receber', 'finance/fluxo', 'dre/relatorio']) {
      const r = await page.goto(`${base}/app/${tela}`, { waitUntil: 'load' });
      await page.waitForTimeout(500);
      check(`tela ${tela} abre`, r?.status() === 200, String(r?.status()));
      await snap(page, SHOTS, tela.replace('/', '-'));
    }
    check('nenhum erro de JavaScript nas telas', errosJs.length === 0, errosJs.join(' | '));
    const dre = await precisa<{ lines: { cmv: { realCents: number } } }>(gerente, 'GET', '/dre/report');
    check('DRE tem o custo certo, já sem o que voltou', Math.abs(dre.lines.cmv.realCents - certo.custo) < 5,
      `sistema ${dre.lines.cmv.realCents}, certo ${certo.custo}`);
    await page.goto(`${base}/app/store/vendas`, { waitUntil: 'load' });
    await page.locator('td:visible', { hasText: 'Sorvete por quilo' }).first().waitFor();
    check('peso aparece com vírgula', await page.locator('td:visible', { hasText: /^2,124$/ }).count() === 1);
    const negativos = one<{ n: number }>('SELECT COUNT(*) AS n FROM products WHERE stock_qty < 0').n;
    check('nenhum estoque negativo', negativos === 0, String(negativos));

    if (process.env.KURUK_SIM_OUT) await db.backup(process.env.KURUK_SIM_OUT);
  } catch (err) {
    check('o dia termina sem travar', false, err instanceof Error ? err.stack ?? err.message : String(err));
  } finally {
    if (server) await teardown(server.server, browser);
  }
  reporter.finish();
}

void main();
