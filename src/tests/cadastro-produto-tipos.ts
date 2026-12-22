/**
 * Cadastro e edição de produto com troca de tipo.
 *
 * Bug que originou o teste: a pessoa escolhia "Simples", digitava o estoque inicial e
 * depois mudava para "Variantes". A tela desligava o controle de estoque, mas o número
 * continuava indo no envio; o servidor gravava o produto e em seguida recusava a entrada
 * com "não controla estoque" — e tentar de novo duplicava o cadastro. A única saída era
 * voltar para "Simples", apagar o número e trocar de novo.
 *
 * Regra validada aqui: campo de estoque que não se aplica ao tipo escolhido é descartado,
 * nunca recusado. Cobre todos os tipos, com e sem controle de estoque, todas as trocas de
 * tipo na edição (em qualquer ordem), produto por peso, chave geral de estoque desligada,
 * lote obrigatório (sem deixar produto pela metade) e a importação por planilha.
 *
 * Rodar: node scripts/test-isolated.js src/tests/cadastro-produto-tipos.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { createServer } from '../core/server';
import { closeDb, getSqlite } from '../core/database/connection';
import { activateTestLicense } from './resetTestDb';
import { unwrap } from './testUtils';

const PORT = Number(process.env.KURUK_PORT ?? 3791);
const base = `http://localhost:${PORT}`;
let failures = 0;

function check(label: string, ok: boolean, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

async function api(p: string, opts: RequestInit = {}, cookie?: string) {
  return fetch(`${base}${p}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

async function loginAs(u: string, p: string): Promise<string | null> {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
  if (!r.ok) return null;
  const m = (r.headers.get('set-cookie') ?? '').match(/kuruk_session=([^;]+)/);
  return m ? `kuruk_session=${m[1]}` : null;
}

type Prod = { id: number; track_stock: number; stock_qty: number; min_stock: number; controla_lote: number; product_type: string };

const TIPOS = ['fisico', 'variante', 'kit', 'combo', 'produzido', 'complemento', 'servico'] as const;
type Tipo = typeof TIPOS[number];
/** Tipos que têm saldo próprio pela configuração padrão (migração 0077). */
const COM_SALDO: Record<Tipo, boolean> = {
  fisico: true, kit: true, combo: true, produzido: true, variante: false, complemento: false, servico: false,
};

/**
 * Executa o `setProductType`/`numField` reais da tela (extraídos do EJS) sobre um
 * formulário de mentira — confere a parte do cliente sem precisar abrir navegador.
 */
function carregarLogicaDaTela() {
  const ejs = fs.readFileSync(path.resolve('src/modules/commercial/views/commercial-products.ejs'), 'utf8');
  const pega = (nome: string): string => {
    const ini = ejs.indexOf(`        ${nome}(`);
    if (ini < 0) throw new Error(`método ${nome} não achado na tela`);
    const fim = ejs.indexOf('\n        },', ini);
    return ejs.slice(ini, fim + '\n        },'.length);
  };
  const src = `({
    typeConfigs: [
      { key: 'fisico', controls_stock: 1, active: 1 }, { key: 'servico', controls_stock: 0, active: 1 },
      { key: 'complemento', controls_stock: 0, active: 1 }, { key: 'variante', controls_stock: 0, active: 1 },
      { key: 'kit', controls_stock: 1, active: 1 }, { key: 'combo', controls_stock: 1, active: 1 },
      { key: 'produzido', controls_stock: 1, active: 1 },
    ],
    form: {},
    typeCfg(t) { return (this.typeConfigs || []).find((x) => x.key === t); },
    typeControlsStock(t) { const c = this.typeCfg(t); return !c || c.controls_stock === 1; },
    ${pega('setProductType')}
    ${pega('numField')}
  })`;
  return vm.runInNewContext(src) as {
    form: Record<string, unknown>;
    setProductType(t: string): void;
    numField(v: unknown): number | undefined;
  };
}

/** Monta o corpo do jeito que o `save()` da tela monta (só a parte de estoque). */
function corpoDaTela(form: Record<string, unknown>, numField: (v: unknown) => number | undefined) {
  return {
    productType: form.productType,
    trackStock: !form.noStockControl,
    controlaLote: !form.noStockControl && form.controlaLote === true,
    minStock: form.noStockControl ? undefined : numField(form.minStock),
    initialStock: !form.noStockControl ? numField(form.initialStock) : undefined,
  };
}

async function main() {
  migrateUp();
  runSeeds();
  activateTestLicense();
  const db = getSqlite();
  const { app } = await createServer();
  const server = app.listen(PORT);
  // Depois do createServer: é ele que registra as capabilities dos módulos.
  for (const cap of ['commercial.variantes', 'commercial.kits', 'commercial.producao', 'commercial.complementos']) {
    db.prepare('UPDATE capabilities SET enabled = 1 WHERE key = ?').run(cap);
  }
  const prod = (id: number) => db.prepare(
    'SELECT id, track_stock, stock_qty, min_stock, controla_lote, product_type FROM products WHERE id = ?',
  ).get(id) as Prod;
  const movs = (id: number) => (db.prepare('SELECT COUNT(*) AS c FROM stock_movements WHERE product_id = ?').get(id) as { c: number }).c;
  let seq = 0;
  const nome = (s: string) => `${s} #${++seq}`;

  try {
    const admin = await loginAs('admin', 'admin');
    check('login admin', admin !== null);
    const post = (body: unknown) => api('/api/commercial/products', { method: 'POST', body: JSON.stringify(body) }, admin!);
    const put = (id: number, body: unknown) => api(`/api/commercial/products/${id}`, { method: 'PUT', body: JSON.stringify(body) }, admin!);
    const setSetting = (key: string, value: string) =>
      api(`/api/settings/${key}`, { method: 'PUT', body: JSON.stringify({ value }) }, admin!);

    // ── 1. O bug relatado, do jeito que a tela antiga mandava ─────────────────────────
    {
      const n = nome('Camiseta (bug)');
      const r = await post({ name: n, productType: 'variante', trackStock: true, initialStock: 10, minStock: 5, controlaLote: true });
      check('variante com estoque inicial preenchido antes → 201', r.status === 201, `${r.status} ${r.status !== 201 ? await r.text() : ''}`);
      const qtd = (db.prepare('SELECT COUNT(*) AS c FROM products WHERE name = ?').get(n) as { c: number }).c;
      check('nenhum cadastro duplicado', qtd === 1, String(qtd));
      if (r.status === 201) {
        const p = prod((await unwrap<{ id: number }>(r)).id);
        check('variante-mãe gravada sem estoque, sem mínimo, sem lote',
          p.track_stock === 0 && p.stock_qty === 0 && p.min_stock === 0 && p.controla_lote === 0, JSON.stringify(p));
        check('nenhuma movimentação lançada na variante-mãe', movs(p.id) === 0);
      }
    }

    // ── 2. A tela: trocar de tipo limpa o que o tipo novo não usa ────────────────────
    {
      const tela = carregarLogicaDaTela();
      tela.form = { productType: 'fisico', noStockControl: false, controlaLote: true, initialStock: '10', minStock: '3' };
      tela.setProductType('variante');
      const corpo = corpoDaTela(tela.form, tela.numField.bind(tela));
      check('tela: ao mudar para variante, estoque inicial não vai no envio', corpo.initialStock === undefined, JSON.stringify(corpo));
      check('tela: ao mudar para variante, mínimo e lote não vão no envio',
        corpo.minStock === undefined && corpo.controlaLote === false && corpo.trackStock === false, JSON.stringify(corpo));
      const r = await post({ name: nome('Camiseta (tela)'), ...corpo });
      check('tela: o envio montado depois da troca é aceito', r.status === 201, String(r.status));

      tela.setProductType('fisico');
      check('tela: voltar para Simples religa o controle de estoque', tela.form.noStockControl === false, JSON.stringify(tela.form));
      tela.form.noStockControl = true; // a pessoa desliga de propósito
      tela.setProductType('servico');
      tela.setProductType('kit');
      check('tela: desligado de propósito continua desligado após ida e volta', tela.form.noStockControl === true);
      tela.form = { productType: 'fisico', noStockControl: false };
      tela.setProductType('variante'); tela.setProductType('complemento'); tela.setProductType('produzido');
      check('tela: variante → complemento → produzido religa o estoque', tela.form.noStockControl === false);
      check('tela: "2,5" vira 2.5', tela.numField('2,5') === 2.5);
      check('tela: "1.234,5" vira 1234.5', tela.numField('1.234,5') === 1234.5);
      check('tela: vazio vira undefined', tela.numField('') === undefined && tela.numField(null) === undefined);
      check('tela: texto inválido vira undefined (não null)', tela.numField('abc') === undefined);
    }

    // ── 3. Criação: todo tipo × controle × estoque inicial ───────────────────────────
    {
      let ok = 0, total = 0;
      const erros: string[] = [];
      for (const tipo of TIPOS) {
        for (const trackStock of [true, false, undefined]) {
          for (const initialStock of [undefined, null, 0, 7, 2.5]) {
            for (const minStock of [undefined, null, 0, 4, 1.5]) {
              total++;
              const body: Record<string, unknown> = { name: nome(`Prod ${tipo}`), productType: tipo, controlaLote: true };
              if (trackStock !== undefined) body.trackStock = trackStock;
              if (initialStock !== undefined) body.initialStock = initialStock;
              if (minStock !== undefined) body.minStock = minStock;
              const r = await post(body);
              if (r.status !== 201) { erros.push(`${JSON.stringify(body)} → ${r.status} ${await r.text()}`); continue; }
              const p = prod((await unwrap<{ id: number }>(r)).id);
              const controla = COM_SALDO[tipo] && trackStock !== false;
              const saldo = controla && typeof initialStock === 'number' ? initialStock : 0;
              const minimo = controla && typeof minStock === 'number' ? minStock : 0;
              if (p.track_stock !== (controla ? 1 : 0) || p.stock_qty !== saldo || p.min_stock !== minimo
                  || p.controla_lote !== (controla ? 1 : 0)) {
                erros.push(`${JSON.stringify(body)} → ${JSON.stringify(p)}`);
                continue;
              }
              ok++;
            }
          }
        }
      }
      check(`criação: ${total} combinações de tipo/controle/estoque aceitas e normalizadas`, ok === total,
        `${ok}/${total} ${erros.slice(0, 3).join(' | ')}`);
    }

    // ── 4. Produto por peso ───────────────────────────────────────────────────────────
    {
      const r = await post({ name: nome('Queijo (kg)'), unit: 'kg', productType: 'fisico', initialStock: 1.25, minStock: 0.5 });
      check('por peso: estoque inicial e mínimo decimais aceitos', r.status === 201, `${r.status}`);
      if (r.status === 201) {
        const p = prod((await unwrap<{ id: number }>(r)).id);
        check('por peso: saldo 1,25 kg e mínimo 0,5 kg gravados', p.stock_qty === 1.25 && p.min_stock === 0.5, JSON.stringify(p));
        const e = await put(p.id, { minStock: 0.75 });
        check('por peso: editar mínimo decimal → 200', e.status === 200, String(e.status));
      }
      const neg = await post({ name: nome('Negativo'), initialStock: -1 });
      check('estoque inicial negativo continua recusado', neg.status === 400, String(neg.status));
    }

    // ── 5. Edição: todas as trocas de tipo, nos dois sentidos ────────────────────────
    {
      let ok = 0, total = 0;
      const erros: string[] = [];
      for (const de of TIPOS) {
        for (const para of TIPOS) {
          if (de === para) continue;
          total++;
          const c = await post({ name: nome(`Troca ${de}>${para}`), productType: de, initialStock: 5, minStock: 2 });
          if (c.status !== 201) { erros.push(`criar ${de} → ${c.status}`); continue; }
          const id = (await unwrap<{ id: number }>(c)).id as number;
          // A tela manda os campos de estoque como estavam no formulário.
          const r1 = await put(id, { productType: para, trackStock: true, minStock: 3, controlaLote: true });
          const p1 = prod(id);
          const r2 = await put(id, { productType: de, trackStock: true, minStock: 1, controlaLote: false });
          const p2 = prod(id);
          const esperado1 = COM_SALDO[para] ? 1 : 0;
          const esperado2 = COM_SALDO[de] ? 1 : 0;
          if (r1.status !== 200 || r2.status !== 200) { erros.push(`${de}>${para}: ${r1.status}/${r2.status}`); continue; }
          if (p1.track_stock !== esperado1 || (esperado1 === 0 && p1.controla_lote !== 0)
              || p1.product_type !== para || p2.track_stock !== esperado2 || p2.product_type !== de) {
            erros.push(`${de}>${para}: ${JSON.stringify(p1)} ${JSON.stringify(p2)}`);
            continue;
          }
          ok++;
        }
      }
      check(`edição: ${total} trocas de tipo (ida e volta) sem erro`, ok === total, `${ok}/${total} ${erros.slice(0, 3).join(' | ')}`);

      // Um produto passando por todos os tipos em sequência, com e sem controle.
      const c = await post({ name: nome('Passeio'), productType: 'fisico', initialStock: 3 });
      const id = (await unwrap<{ id: number }>(c)).id as number;
      const ordem: Tipo[] = ['variante', 'kit', 'servico', 'produzido', 'complemento', 'combo', 'fisico', 'variante', 'servico', 'fisico'];
      const falhas: string[] = [];
      for (const [i, t] of ordem.entries()) {
        const r = await put(id, { productType: t, trackStock: i % 2 === 0, minStock: 2, controlaLote: i % 3 === 0 });
        if (r.status !== 200) falhas.push(`${t}: ${r.status} ${await r.text()}`);
      }
      check('edição: produto passa por todos os tipos em sequência', falhas.length === 0, falhas.join(' | '));
      const final = prod(id);
      check('edição: saldo existente não é perdido nas trocas', final.stock_qty === 3, JSON.stringify(final));
    }

    // ── 6. Variante com filhas ────────────────────────────────────────────────────────
    {
      const pai = await unwrap<{ id: number }>(await post({ name: nome('Tênis'), productType: 'variante', initialStock: 9, minStock: 2 }));
      const attr = await unwrap<{ id: number }>(await api('/api/commercial/attributes', { method: 'POST', body: JSON.stringify({ name: `Tam ${seq}` }) }, admin!));
      const v1 = await unwrap<{ id: number }>(await api(`/api/commercial/attributes/${attr.id}/values`, { method: 'POST', body: JSON.stringify({ value: '38' }) }, admin!));
      const v2 = await unwrap<{ id: number }>(await api(`/api/commercial/attributes/${attr.id}/values`, { method: 'POST', body: JSON.stringify({ value: '40' }) }, admin!));
      const gen = await api(`/api/commercial/products/${pai.id}/attributes/generate-variants`,
        { method: 'POST', body: JSON.stringify({ attributeValueIds: [v1.id, v2.id] }) }, admin!);
      const g = await unwrap<{ created: number[] }>(gen);
      check('variante: filhas geradas', gen.status === 201 && g.created.length === 2, `${gen.status} ${JSON.stringify(g)}`);
      const filha = g.created[0];
      check('variante: filha nasce controlando estoque', prod(filha).track_stock === 1);
      const e1 = await put(filha, { productType: 'variante', trackStock: true, minStock: 2, priceCents: 1990 });
      check('variante: editar filha (preço/mínimo) → 200 e continua com estoque',
        e1.status === 200 && prod(filha).track_stock === 1 && prod(filha).min_stock === 2, `${e1.status} ${JSON.stringify(prod(filha))}`);
      const mov = await api('/api/commercial/stock/move', { method: 'POST', body: JSON.stringify({ productId: filha, type: 'entrada', qty: 4 }) }, admin!);
      check('variante: entrada de estoque na filha funciona', mov.ok && prod(filha).stock_qty === 4, `${mov.status} ${JSON.stringify(prod(filha))}`);
      const e2 = await put(pai.id, { productType: 'variante', trackStock: true, minStock: 7, controlaLote: true, priceCents: 2500 });
      check('variante: editar mãe com campos de estoque → 200, mãe segue sem estoque',
        e2.status === 200 && prod(pai.id).track_stock === 0 && prod(pai.id).controla_lote === 0, `${e2.status} ${JSON.stringify(prod(pai.id))}`);
      check('variante: filha não é afetada pela edição da mãe', prod(filha).track_stock === 1 && prod(filha).stock_qty === 4);
    }

    // ── 7. Kit/combo com componentes e produzido com ficha técnica ────────────────────
    {
      const comp = await unwrap<{ id: number }>(await post({ name: nome('Componente'), initialStock: 20 }));
      for (const tipo of ['kit', 'combo'] as const) {
        const k = await unwrap<{ id: number }>(await post({ name: nome(tipo), productType: tipo, trackStock: false, initialStock: 5, minStock: 1 }));
        check(`${tipo}: sem controle e com estoque digitado → criado sem saldo`, prod(k.id).track_stock === 0 && prod(k.id).stock_qty === 0, JSON.stringify(prod(k.id)));
        const it = await api(`/api/commercial/products/${k.id}/kit-items`, { method: 'POST', body: JSON.stringify({ componentProductId: comp.id, qty: 2 }) }, admin!);
        check(`${tipo}: componente adicionado`, it.status === 201 || it.status === 200, String(it.status));
        const e = await put(k.id, { productType: tipo, trackStock: true, minStock: 2 });
        check(`${tipo}: religar controle na edição → 200`, e.status === 200 && prod(k.id).track_stock === 1, String(e.status));
      }
      const insumo = await unwrap<{ id: number }>(await post({ name: nome('Insumo'), unit: 'kg', initialStock: 3.5 }));
      const pr = await unwrap<{ id: number }>(await post({ name: nome('Bolo'), productType: 'produzido', initialStock: 2 }));
      check('produzido: criado com estoque inicial', prod(pr.id).stock_qty === 2 && prod(pr.id).track_stock === 1);
      const ri = await api(`/api/commercial/products/${pr.id}/recipe-items`, { method: 'POST', body: JSON.stringify({ inputProductId: insumo.id, qty: 0.3 }) }, admin!);
      check('produzido: insumo adicionado à ficha técnica', ri.status === 201 || ri.status === 200, `${ri.status} ${ri.ok ? '' : await ri.text()}`);
      const cpl = await post({ name: nome('Bacon extra'), productType: 'complemento', trackStock: true, initialStock: 50, minStock: 5 });
      check('complemento: estoque digitado é descartado, não recusado', cpl.status === 201, String(cpl.status));
    }

    // ── 8. Tipo com estoque desligado em Configurações › Tipos de produto ─────────────
    {
      const off = await api('/api/commercial/product-types/kit', { method: 'PUT', body: JSON.stringify({ controlsStock: false }) }, admin!);
      check('config: kit passa a não controlar estoque', off.ok, String(off.status));
      const r = await post({ name: nome('Kit sem saldo'), productType: 'kit', trackStock: true, initialStock: 8 });
      check('config: kit com estoque digitado → 201 sem saldo', r.status === 201 && prod((await unwrap<{ id: number }>(r)).id).stock_qty === 0, String(r.status));
      await api('/api/commercial/product-types/kit', { method: 'PUT', body: JSON.stringify({ controlsStock: true }) }, admin!);
    }

    // ── 9. Chave geral de estoque desligada ───────────────────────────────────────────
    {
      await setSetting('estoque.controlar_quantidade', '0');
      const r = await post({ name: nome('Sem chave'), productType: 'fisico', initialStock: 10 });
      check('chave geral desligada: estoque inicial ignorado, cadastro aceito', r.status === 201, `${r.status}`);
      await setSetting('estoque.controlar_quantidade', '1');
    }

    // ── 10. Lote obrigatório: recusa sem deixar produto pela metade ──────────────────
    {
      await setSetting('estoque.lote_obrigatorio', '1');
      const n = nome('Remédio');
      const r = await post({ name: n, productType: 'fisico', controlaLote: true, initialStock: 5 });
      const qtd = () => (db.prepare('SELECT COUNT(*) AS c FROM products WHERE name = ?').get(n) as { c: number }).c;
      check('lote obrigatório: estoque inicial sem lote é recusado', r.status === 400, String(r.status));
      check('lote obrigatório: produto NÃO fica gravado pela metade', qtd() === 0, String(qtd()));
      const r2 = await post({ name: n, productType: 'fisico', controlaLote: true });
      check('lote obrigatório: salvar de novo sem o estoque inicial funciona', r2.status === 201 && qtd() === 1, `${r2.status} ${qtd()}`);
      const r3 = await post({ name: nome('Remédio variante'), productType: 'variante', controlaLote: true, initialStock: 5 });
      check('lote obrigatório: variante com estoque digitado continua aceita', r3.status === 201, String(r3.status));
      await setSetting('estoque.lote_obrigatorio', '0');
    }

    // ── 11. Importação por planilha ───────────────────────────────────────────────────
    {
      const H = 'uuid;sku;codigo_barras;nome;descricao;categoria;unidade;preco_venda;preco_custo;estoque_minimo;estoque_inicial;ncm;cest;csosn;cst;origem;tipo;produto_pai;atributos;componentes;ficha_tecnica;grupos_complemento;controla_estoque;visivel_cardapio';
      const linha = (sku: string, nomeP: string, tipo: string, estoque: string, controla: string, pai = '') =>
        ['', sku, '', nomeP, '', '', 'un', '10,00', '5,00', '1', estoque, '', '', '', '', '', tipo, pai, '', '', '', '', controla, ''].join(';');
      const csv = [H,
        linha('IMP-MAE', 'Camisa importada', 'variante', '12', ''),
        linha('IMP-SEM', 'Sem controle importado', 'fisico', '7', 'nao'),
        linha('IMP-SRV', 'Serviço importado', 'servico', '3', 'sim'),
        linha('IMP-OK', 'Com estoque importado', 'fisico', '4', ''),
      ].join('\r\n') + '\r\n';
      const r = await api('/api/commercial/products/import/commit', { method: 'POST', body: JSON.stringify({ csv }) }, admin!);
      const body = await r.text();
      check('importação: linhas sem controle com estoque inicial não derrubam a importação', r.ok, `${r.status} ${body.slice(0, 300)}`);
      const bySku = (s: string) => db.prepare('SELECT track_stock, stock_qty FROM products WHERE sku = ?').get(s) as { track_stock: number; stock_qty: number } | undefined;
      check('importação: variante-mãe sem saldo', bySku('IMP-MAE')?.track_stock === 0 && bySku('IMP-MAE')?.stock_qty === 0, JSON.stringify(bySku('IMP-MAE')));
      check('importação: controla_estoque=nao sem saldo', bySku('IMP-SEM')?.stock_qty === 0, JSON.stringify(bySku('IMP-SEM')));
      check('importação: serviço sem estoque mesmo com "sim"', bySku('IMP-SRV')?.track_stock === 0, JSON.stringify(bySku('IMP-SRV')));
      check('importação: produto simples recebe o estoque inicial', bySku('IMP-OK')?.stock_qty === 4, JSON.stringify(bySku('IMP-OK')));
    }

    // ── 12. A tela de produtos continua renderizando ─────────────────────────────────
    {
      const r = await api('/app/commercial/produtos', {}, admin!);
      const html = await r.text();
      check('tela de produtos renderiza', r.status === 200 && html.includes('setProductType'), String(r.status));
    }
  } finally {
    server.close();
    closeDb();
  }

  console.log(failures === 0 ? '\nTodos os testes passaram.' : `\n${failures} falha(s).`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
