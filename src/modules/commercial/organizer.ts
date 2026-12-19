import type Database from 'better-sqlite3';

/**
 * Organizador de produtos: lê o cadastro, o estoque e as vendas e sugere o que arrumar.
 *
 * Só LÊ. Quem grava são as rotas de `organizerRoutes.ts`, uma por sugestão aceita na tela
 * Organizar produtos. O banco vem por parâmetro porque `scripts/organizar-produtos.ts` usa
 * a mesma análise sobre um arquivo aberto em modo somente leitura.
 */

const JANELA_DIAS = 30; // vendas usadas para o ritmo de saída do estoque
export const HISTORICO_MINIMO = 7; // com menos dias que isso, o ritmo é chute
const DIAS_ALERTA = 7; // estoque que acaba antes disso entra em "comprar"
export const DIAS_COMPRA = 15; // quantos dias a compra sugerida cobre
export const DIAS_PARADO = 60;
export const JANELA_COMBO = 180;
const VENDAS_MINIMAS_PAR = 3; // abaixo disso o par é coincidência
const PARTE_MINIMA_PAR = 0.3; // o par tem de estar em 30% das vendas do menos vendido dos dois
const DESCONTO_COMBO = 0.08;
const MARGEM_MINIMA = 0.3;

/** Palavra no nome do produto → categoria provável. A primeira regra que casa vence. */
const REGRAS: [string, string[]][] = [
  ['Combos', ['combo', 'kit']],
  ['Pastéis', ['pastel']],
  ['Açaí', ['acai']],
  ['Sorvetes', ['sorvete', 'picole', 'casquinha', 'sundae', 'milk shake', 'milkshake', 'paleta']],
  ['Lanches', ['lanche', 'hamburguer', 'burger', 'sanduiche', 'misto', 'hot dog', 'cachorro quente', 'x salada', 'x bacon', 'x tudo', 'x egg']],
  ['Pizzas', ['pizza', 'esfiha']],
  ['Salgados', ['coxinha', 'kibe', 'quibe', 'empada', 'enroladinho', 'risole', 'salgado']],
  ['Salgadinhos', ['salgadinho', 'batata chips', 'amendoim', 'pipoca']],
  ['Bebidas', ['refrigerante', 'refri', 'suco', 'agua mineral', 'agua com gas', 'cerveja', 'guarana', 'coca cola', 'energetico', 'cafe']],
  ['Balas e doces', ['bala', 'chiclete', 'pirulito', 'chocolate', 'bombom', 'brigadeiro', 'pacoca', 'doce']],
];
const COMIDA = ['lanche', 'pastel', 'pastei', 'salgad', 'hambur', 'pizza', 'porc', 'prato'];
const BEBIDA = ['bebida', 'refriger', 'suco'];
const VAZIAS = new Set(['com', 'sem', 'para', 'das', 'dos', 'por', 'lata', 'grande', 'pequeno', 'medio', 'quilo', 'barra', 'rolo']);

interface Produto {
  id: number; name: string; category_id: number | null; categoria: string | null; unit: string;
  price_cents: number; cost_cents: number; track_stock: number; stock_qty: number; min_stock: number;
  product_type: string; parent_product_id: number | null; tem_variacao: number;
}
interface Parte { dono: number; parte: number; qty: number }
interface Categoria { id: number; name: string; parent_id: number | null; produtos: number }
interface Dados { produtos: Produto[]; fichas: Parte[]; kits: Parte[]; categorias: Categoria[]; diasHistorico: number }

interface Ref { id: number; name: string }
export interface SugestaoCategoria { id: number; produto: string; categoriaId: number | null; categoria: string | null; motivo: string }
export interface ItemCompra { id: number; produto: string; unidade: string; tem: number; dura: number | null; comprar: number }
export interface SugestaoCombo {
  ids: [number, number]; produtos: string; separado: number; preco: number; margem: number | null;
  juntos?: number; parte?: number;
}
export interface Analise {
  totalProdutos: number;
  diasHistorico: number;
  categorias: { semCategoria: SugestaoCategoria[]; repetidas: { manter: Ref; juntar: Ref[] }[]; vazias: Ref[] };
  cadastro: {
    repetidos: Ref[][]; semPreco: Ref[]; semCusto: Ref[];
    prejuizo: (Ref & { preco: number; custo: number })[];
  };
  estoque: {
    comprar: ItemCompra[];
    minimos: { id: number; produto: string; unidade: string; minimo: number }[];
    parados: { produto: string; unidade: string; tem: number; valor: number }[];
    poucoHistorico: boolean;
  };
  combos: { combos: SugestaoCombo[]; ideias: SugestaoCombo[] };
  abc: { produto: string; total: number; classe: 'A' | 'B' | 'C'; parte: number }[];
}

const norm = (s: unknown): string => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();
const singular = (w: string): string => (w.length > 4 ? w.replace(/(eis|ois|ais)$/, (f) => `${f[0]}l`).replace(/s$/, '') : w);
const palavras = (s: string): string[] => norm(s).split(' ')
  .filter((w) => w.length > 2 && !VAZIAS.has(w) && !/^\d/.test(w)).map(singular);
/** Nome sem acento, maiúscula nem plural: "Pastéis" e "pastel" dão a mesma chave. */
export const chaveNome = (s: unknown): string => norm(s).split(' ').map(singular).join(' ');
const contem = (nome: string, termo: string): boolean => ` ${chaveNome(nome)} `.includes(` ${chaveNome(termo)} `);
const ehPeso = (u: string): boolean => ['kg', 'g', 'l', 'ml'].includes(String(u ?? '').toLowerCase());
const arred3 = (n: number): number => Math.round(n * 1000) / 1000;
const agrupar = <T>(itens: T[], chave: (i: T) => string): T[][] => {
  const grupos = new Map<string, T[]>();
  for (const i of itens) {
    const k = chave(i);
    const g = grupos.get(k);
    if (g) g.push(i); else grupos.set(k, [i]);
  }
  return [...grupos.values()];
};

function carregar(db: Database.Database): Dados {
  const produtos = db.prepare(
    `SELECT p.id, p.name, c.id AS category_id, c.name AS categoria, p.unit, p.price_cents, p.cost_cents, p.track_stock,
            p.stock_qty, p.min_stock, p.product_type, p.parent_product_id,
            EXISTS (SELECT 1 FROM products v WHERE v.parent_product_id = p.id AND v.deleted_at IS NULL) AS tem_variacao
       FROM products p LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
      WHERE p.deleted_at IS NULL AND p.active = 1 ORDER BY p.name`).all() as Produto[];
  const fichas = db.prepare(
    'SELECT produced_product_id AS dono, input_product_id AS parte, qty FROM product_recipe_items WHERE deleted_at IS NULL').all() as Parte[];
  const kits = db.prepare(
    `SELECT k.kit_product_id AS dono, k.component_product_id AS parte, k.qty FROM kit_items k
       JOIN products p ON p.id = k.kit_product_id AND p.deleted_at IS NULL WHERE k.deleted_at IS NULL`).all() as Parte[];
  // A contagem inclui produto inativo: a categoria dele não está vazia.
  const categorias = db.prepare(
    `SELECT c.id, c.name, c.parent_id,
            (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS produtos
       FROM categories c WHERE c.deleted_at IS NULL ORDER BY c.name`).all() as Categoria[];
  const { dias } = db.prepare(
    `SELECT COALESCE(CAST(julianday('now') - julianday(MIN(created_at)) AS INTEGER) + 1, 0) AS dias
       FROM sales WHERE status = 'concluida' AND deleted_at IS NULL`).get() as { dias: number };
  return { produtos, fichas, kits, categorias, diasHistorico: dias };
}

/** Custo do produto; em produzido e combo soma as partes, porque o custo próprio é zero. */
function calcularCustos({ produtos, fichas, kits }: Dados): Map<number, number> {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const partes = new Map<number, Parte[]>();
  for (const x of [...fichas, ...kits]) partes.set(x.dono, [...(partes.get(x.dono) ?? []), x]);
  const custo = (id: number, visto: Set<number>): number => {
    const lista = partes.get(id);
    if (!lista || visto.has(id)) return porId.get(id)?.cost_cents ?? 0;
    const caminho = new Set(visto).add(id);
    return Math.round(lista.reduce((s, x) => s + custo(x.parte, caminho) * x.qty, 0));
  };
  return new Map(produtos.map((p) => [p.id, custo(p.id, new Set())]));
}

function analisarCategorias({ produtos, categorias }: Dados): Analise['categorias'] {
  const palavrasDe = new Map(produtos.map((p) => [p.id, palavras(p.name)]));
  const nomeDe = new Map(categorias.map((c) => [c.id, c.name]));
  const sugerir = (p: Produto): Omit<SugestaoCategoria, 'id' | 'produto'> => {
    // 1º: produtos parecidos que a própria loja já classificou.
    const votos = new Map<number, number>();
    const minhas = new Set(palavrasDe.get(p.id));
    for (const o of produtos) {
      if (o.category_id === null || o.id === p.id) continue;
      const comuns = palavrasDe.get(o.id)!.filter((w) => minhas.has(w)).length;
      if (comuns) votos.set(o.category_id, (votos.get(o.category_id) ?? 0) + comuns);
    }
    const ordenados = [...votos].sort((a, b) => b[1] - a[1]);
    if (ordenados.length && (ordenados.length === 1 || ordenados[0][1] > ordenados[1][1])) {
      const id = ordenados[0][0];
      return { categoriaId: id, categoria: nomeDe.get(id) ?? null, motivo: 'Parecido com outros dessa categoria' };
    }
    const regra = REGRAS.find(([, termos]) => termos.some((t) => contem(p.name, t)));
    if (!regra) return { categoriaId: null, categoria: null, motivo: 'Sem palpite: escolha à mão' };
    const existente = categorias.find((c) => chaveNome(c.name) === chaveNome(regra[0]));
    return existente
      ? { categoriaId: existente.id, categoria: existente.name, motivo: 'Pelo nome do produto' }
      : { categoriaId: null, categoria: regra[0], motivo: 'Categoria nova, pelo nome do produto' };
  };
  const maes = new Set(categorias.map((c) => c.parent_id));
  const ref = (c: Categoria): Ref => ({ id: c.id, name: c.name });
  return {
    semCategoria: produtos.filter((p) => p.category_id === null && p.parent_product_id === null)
      .map((p) => ({ id: p.id, produto: p.name, ...sugerir(p) })),
    // Fica a que tem mais produtos; as outras vão para dentro dela.
    repetidas: agrupar(categorias, (c) => `${c.parent_id ?? ''}|${chaveNome(c.name)}`).filter((g) => g.length > 1).map((g) => {
      const [manter, ...juntar] = [...g].sort((a, b) => b.produtos - a.produtos || a.id - b.id);
      return { manter: ref(manter), juntar: juntar.map(ref) };
    }),
    vazias: categorias.filter((c) => !c.produtos && !maes.has(c.id)).map(ref),
  };
}

function analisarCadastro({ produtos, fichas, kits }: Dados, custos: Map<number, number>): Analise['cadastro'] {
  const insumos = new Set(fichas.map((f) => f.parte));
  const compostos = new Set([...fichas, ...kits].map((x) => x.dono));
  const custo = (p: Produto): number => custos.get(p.id) ?? 0;
  const vendaveis = produtos.filter((p) => p.product_type !== 'complemento' && !p.tem_variacao
    && !(insumos.has(p.id) && p.price_cents === 0));
  return {
    repetidos: agrupar(produtos.filter((p) => !p.parent_product_id), (p) => chaveNome(p.name))
      .filter((g) => g.length > 1).map((g) => g.map(({ id, name }) => ({ id, name }))),
    semPreco: vendaveis.filter((p) => p.price_cents <= 0).map(({ id, name }) => ({ id, name })),
    semCusto: produtos.filter((p) => !p.tem_variacao && p.product_type !== 'servico' && custo(p) <= 0)
      .map((p) => ({ id: p.id, name: p.name + (compostos.has(p.id) ? ' (falta custo nas partes)' : '') })),
    prejuizo: vendaveis.filter((p) => p.price_cents > 0 && custo(p) >= p.price_cents)
      .map((p) => ({ id: p.id, name: p.name, preco: p.price_cents, custo: custo(p) })),
  };
}

function analisarEstoque(db: Database.Database, { produtos, diasHistorico }: Dados): Analise['estoque'] {
  const janela = Math.min(JANELA_DIAS, diasHistorico);
  // Saída líquida por venda: já traz o insumo da ficha e a peça do combo, e desconta o que voltou.
  const saidas = new Map((db.prepare(
    `SELECT product_id AS id, SUM(CASE type WHEN 'saida' THEN qty WHEN 'entrada' THEN -qty ELSE 0 END) AS qtd
       FROM stock_movements WHERE ref_entity IN ('sale', 'sale_return') AND created_at >= datetime('now', ?)
      GROUP BY product_id`).all(`-${JANELA_DIAS} days`) as { id: number; qtd: number }[]).map((r) => [r.id, r.qtd]));
  const datas = new Map((db.prepare(
    `SELECT product_id AS id, CAST(julianday('now') - julianday(MIN(created_at)) AS INTEGER) AS primeiro,
            CAST(julianday('now') - julianday(MAX(CASE WHEN type = 'saida' AND ref_entity = 'sale' THEN created_at END)) AS INTEGER) AS ultima
       FROM stock_movements GROUP BY product_id`).all() as { id: number; primeiro: number; ultima: number | null }[]).map((r) => [r.id, r]));
  const controlados = produtos.filter((p) => p.track_stock && !p.tem_variacao);
  const comprar: ItemCompra[] = [];
  const minimos: Analise['estoque']['minimos'] = [];
  for (const p of controlados) {
    const ritmo = janela >= HISTORICO_MINIMO ? Math.max(0, saidas.get(p.id) ?? 0) / janela : 0;
    const inteiro = (n: number): number => (ehPeso(p.unit) ? arred3(n) : Math.ceil(n - 1e-9));
    const dura = ritmo > 0 ? Math.max(0, p.stock_qty) / ritmo : null;
    const abaixo = p.stock_qty <= 0 ? ritmo > 0 || p.stock_qty < 0 : p.min_stock > 0 && p.stock_qty <= p.min_stock;
    if (abaixo || (dura !== null && dura < DIAS_ALERTA)) {
      const alvo = Math.max(ritmo * DIAS_COMPRA, p.min_stock);
      comprar.push({
        id: p.id, produto: p.name, unidade: p.unit, tem: arred3(p.stock_qty),
        dura: dura === null ? null : Math.floor(dura), comprar: inteiro(Math.max(0, alvo - p.stock_qty)),
      });
    }
    const ideal = inteiro(ritmo * DIAS_ALERTA);
    if (p.min_stock <= 0 && ideal > 0) minimos.push({ id: p.id, produto: p.name, unidade: p.unit, minimo: ideal });
  }
  const parados = controlados.filter((p) => {
    const d = datas.get(p.id);
    return p.stock_qty > 0 && d && (d.ultima ?? d.primeiro) >= DIAS_PARADO;
  }).map((p) => ({ produto: p.name, unidade: p.unit, tem: arred3(p.stock_qty), valor: Math.round(p.stock_qty * p.cost_cents) }))
    .sort((a, b) => b.valor - a.valor);
  comprar.sort((a, b) => (a.dura ?? -1) - (b.dura ?? -1));
  return { comprar, minimos, parados, poucoHistorico: janela < HISTORICO_MINIMO };
}

/** Maior preço terminado em ,90 ou ,50 que já dá o desconto do combo. */
export function precoCombo(soma: number): number {
  const alvo = Math.floor(soma * (1 - DESCONTO_COMBO));
  const reais = Math.floor(alvo / 100) * 100;
  return [reais + 90, reais + 50, reais - 10].find((v) => v <= alvo) ?? 0;
}

function analisarCombos(db: Database.Database, { produtos, kits }: Dados, custos: Map<number, number>): Analise['combos'] {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const serve = (p: Produto | undefined): p is Produto => !!p && p.price_cents > 0 && !ehPeso(p.unit) && !p.tem_variacao
    && !['kit', 'combo', 'complemento', 'servico'].includes(p.product_type);
  // Só o item principal de cada linha: granola do açaí e peça de combo não são "compra junto".
  const linhas = db.prepare(
    `SELECT DISTINCT i.sale_id AS venda, i.product_id AS id FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'concluida' AND s.deleted_at IS NULL AND s.created_at >= datetime('now', ?) AND i.unit_price_cents > 0
        AND (i.line_group_uuid IS NULL OR i.id = (SELECT MIN(x.id) FROM sale_items x
              WHERE x.sale_id = i.sale_id AND x.line_group_uuid = i.line_group_uuid))`,
  ).all(`-${JANELA_COMBO} days`) as { venda: number; id: number }[];
  const cestas = agrupar(linhas, (l) => String(l.venda)).map((g) => g.map((l) => l.id).sort((a, b) => a - b));
  const vezes = new Map<number, number>();
  const pares = new Map<string, number>();
  for (const ids of cestas) {
    ids.forEach((a, i) => {
      vezes.set(a, (vezes.get(a) ?? 0) + 1);
      for (const b of ids.slice(i + 1)) pares.set(`${a}-${b}`, (pares.get(`${a}-${b}`) ?? 0) + 1);
    });
  }
  const partesDoKit = new Map<number, Set<number>>();
  for (const k of kits) partesDoKit.set(k.dono, (partesDoKit.get(k.dono) ?? new Set()).add(k.parte));
  const jaExiste = (a: number, b: number): boolean => [...partesDoKit.values()].some((s) => s.has(a) && s.has(b));
  const montar = (a: Produto, b: Produto): SugestaoCombo | null => {
    const separado = a.price_cents + b.price_cents;
    const [ca, cb] = [custos.get(a.id) ?? 0, custos.get(b.id) ?? 0];
    const preco = precoCombo(separado);
    const semCusto = ca <= 0 || cb <= 0;
    const margem = (preco - ca - cb) / preco;
    if (preco <= 0 || (!semCusto && margem < MARGEM_MINIMA)) return null;
    return { ids: [a.id, b.id], produtos: `${a.name} + ${b.name}`, separado, preco, margem: semCusto ? null : Math.round(margem * 100) };
  };
  const achados: { combo: SugestaoCombo; peso: number }[] = [];
  for (const [chave, juntos] of pares) {
    const [a, b] = chave.split('-').map((n) => porId.get(Number(n)));
    if (juntos < VENDAS_MINIMAS_PAR || !serve(a) || !serve(b) || jaExiste(a.id, b.id)) continue;
    const [va, vb] = [vezes.get(a.id)!, vezes.get(b.id)!];
    // Quantas vezes mais que o acaso os dois saem juntos: tira o par que só é popular.
    const forca = (juntos * cestas.length) / (va * vb);
    const parte = juntos / Math.min(va, vb);
    if (forca < 1.2 || parte < PARTE_MINIMA_PAR) continue;
    const combo = montar(a, b);
    if (combo) achados.push({ combo: { ...combo, juntos, parte }, peso: juntos * Math.log(forca) });
  }
  const combos = achados.sort((x, y) => y.peso - x.peso).slice(0, 10).map((x) => x.combo);
  const ideias: SugestaoCombo[] = [];
  if (!combos.length) {
    const da = (termos: string[]): Produto[] => produtos.filter((p) => serve(p) && termos.some((t) => norm(p.categoria).includes(t)))
      .sort((x, y) => (vezes.get(y.id) ?? 0) - (vezes.get(x.id) ?? 0)).slice(0, 3);
    for (const a of da(COMIDA)) {
      for (const b of da(BEBIDA)) {
        const c = a.id !== b.id && !jaExiste(a.id, b.id) ? montar(a, b) : null;
        if (c) ideias.push(c);
      }
    }
  }
  return { combos, ideias: ideias.slice(0, 5) };
}

/** Curva ABC: A faz 80% do faturamento, B os 15% seguintes, C o resto. */
function analisarAbc(db: Database.Database): Analise['abc'] {
  const linhas = db.prepare(
    `SELECT p.name AS produto, SUM(i.total_cents) AS total FROM sale_items i
       JOIN sales s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id
      WHERE s.status = 'concluida' AND s.deleted_at IS NULL AND s.created_at >= datetime('now', '-90 days')
      GROUP BY p.id HAVING SUM(i.total_cents) > 0 ORDER BY SUM(i.total_cents) DESC`).all() as { produto: string; total: number }[];
  const geral = linhas.reduce((s, l) => s + l.total, 0);
  let antes = 0;
  return linhas.map((l) => {
    const classe = antes < geral * 0.8 ? 'A' : antes < geral * 0.95 ? 'B' : 'C';
    antes += l.total;
    return { ...l, classe, parte: Math.round((l.total / geral) * 1000) / 10 };
  });
}

export function analisarProdutos(db: Database.Database): Analise {
  const dados = carregar(db);
  const custos = calcularCustos(dados);
  return {
    totalProdutos: dados.produtos.length,
    diasHistorico: dados.diasHistorico,
    categorias: analisarCategorias(dados),
    cadastro: analisarCadastro(dados, custos),
    estoque: analisarEstoque(db, dados),
    combos: analisarCombos(db, dados, custos),
    abc: analisarAbc(db),
  };
}
