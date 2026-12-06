import { comandaRepository } from './repositories/ComandaRepository';

/**
 * Sugestões de venda para o garçom ("lançou pastel → sugere suco/refrigerante").
 *
 * Aprende com o histórico REAL da própria loja (análise de cesta): conta quais produtos
 * foram pedidos juntos na mesma comanda e ranqueia por confiança, "lift" (o quanto o par
 * é mais frequente que o acaso), período do dia e recência. Roda local, numa consulta ao
 * SQLite — leve para notebook fraco e sem depender de rede. Não precisa de tabela nova:
 * o modelo é recalculado do próprio histórico e guardado em memória por alguns minutos.
 *
 * Loja nova (pouco histórico): preenche com regras por categoria (salgado/lanche →
 * bebida) usando os mais vendidos da categoria-alvo, marcados como `reason: 'categoria'`.
 */

const WINDOW_DAYS = 180;
const MAX_ROWS = 60_000;
const MODEL_TTL_MS = 10 * 60_000;
/** Mínimo de comandas em que o par apareceu junto — abaixo disso é coincidência. */
const MIN_SUPPORT = 3;
const MIN_CONFIDENCE = 0.05;
const HALF_LIFE_DAYS = 60;

export type Period = 'manha' | 'almoco' | 'tarde' | 'noite';
const PERIODS: Period[] = ['manha', 'almoco', 'tarde', 'noite'];

export function periodOfHour(hour: number): Period {
  if (hour < 11) return 'manha';
  if (hour < 15) return 'almoco';
  if (hour < 18) return 'tarde';
  return 'noite';
}

interface Pair {
  w: number; // peso (com decaimento por recência)
  n: number; // nº de comandas em que apareceu junto
  period: Record<Period, number>;
}

interface Model {
  builtAt: number;
  baskets: number;
  weightOf: Map<number, number>;
  pairs: Map<number, Map<number, Pair>>;
  categoryOf: Map<number, number | null>;
  topByCategory: Map<number, { productId: number; sold: number }[]>;
  categoryName: Map<number, string>;
}

let model: Model | null = null;

/** Invalida o cache (usado em testes e quando muita coisa muda de uma vez). */
export function resetSuggestionModel(): void {
  model = null;
}

function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const MAIN_KEYWORDS = ['lanche', 'pastel', 'salgad', 'hambur', 'burger', 'pizza', 'prato', 'porc', 'espet', 'hot dog', 'cachorro', 'crepe', 'tapioca', 'marmit', 'executivo', 'refeic', 'sanduiche', 'coxinha', 'esfiha'];
const DRINK_KEYWORDS = ['bebida', 'refriger', 'suco', 'agua', 'cerveja', 'drink'];

function matchesAny(name: string, keywords: string[]): boolean {
  const n = norm(name);
  return keywords.some((k) => n.includes(k));
}

function buildModel(): Model {
  const rows = comandaRepository.raw(
    `SELECT ci.comanda_id AS cid, ci.product_id AS pid,
            CAST(strftime('%H', ci.updated_at, 'localtime') AS INTEGER) AS hour,
            CAST(julianday('now') - julianday(ci.updated_at) AS INTEGER) AS age_days
       FROM comanda_items ci
       JOIN comandas c ON c.id = ci.comanda_id
      WHERE ci.deleted_at IS NULL AND ci.voided_at IS NULL
        AND c.deleted_at IS NULL AND c.status <> 'cancelada'
        AND ci.updated_at >= datetime('now', ?)
        -- só o item principal de cada linha: complemento (granola, leite) não é "outro pedido"
        AND (ci.line_group_uuid IS NULL
             OR ci.id = (SELECT MIN(x.id) FROM comanda_items x
                          WHERE x.comanda_id = ci.comanda_id AND x.line_group_uuid = ci.line_group_uuid
                            AND x.deleted_at IS NULL))
      ORDER BY ci.id DESC
      LIMIT ${MAX_ROWS}`,
    `-${WINDOW_DAYS} days`,
  ) as { cid: number; pid: number; hour: number; age_days: number }[];

  const baskets = new Map<number, { pids: Set<number>; hour: number; age: number }>();
  for (const r of rows) {
    let b = baskets.get(r.cid);
    if (!b) { b = { pids: new Set(), hour: r.hour, age: r.age_days }; baskets.set(r.cid, b); }
    b.pids.add(r.pid);
  }

  const weightOf = new Map<number, number>();
  const pairs = new Map<number, Map<number, Pair>>();
  for (const b of baskets.values()) {
    const w = Math.pow(0.5, Math.max(0, b.age) / HALF_LIFE_DAYS);
    const period = periodOfHour(Number.isFinite(b.hour) ? b.hour : 12);
    const ids = [...b.pids];
    for (const a of ids) {
      weightOf.set(a, (weightOf.get(a) ?? 0) + w);
      for (const c of ids) {
        if (a === c) continue;
        let m = pairs.get(a);
        if (!m) { m = new Map(); pairs.set(a, m); }
        let p = m.get(c);
        if (!p) { p = { w: 0, n: 0, period: { manha: 0, almoco: 0, tarde: 0, noite: 0 } }; m.set(c, p); }
        p.w += w;
        p.n += 1;
        p.period[period] += w;
      }
    }
  }

  const categoryOf = new Map<number, number | null>();
  const categoryName = new Map<number, string>();
  for (const p of comandaRepository.raw(
    'SELECT id, category_id FROM products WHERE deleted_at IS NULL',
  ) as { id: number; category_id: number | null }[]) categoryOf.set(p.id, p.category_id);
  for (const c of comandaRepository.raw(
    'SELECT id, name FROM categories WHERE deleted_at IS NULL',
  ) as { id: number; name: string }[]) categoryName.set(c.id, c.name);

  // Mais vendidos por categoria (para o preenchimento de loja nova).
  const topByCategory = new Map<number, { productId: number; sold: number }[]>();
  for (const [pid, w] of weightOf) {
    const cat = categoryOf.get(pid);
    if (cat == null) continue;
    const list = topByCategory.get(cat) ?? [];
    list.push({ productId: pid, sold: w });
    topByCategory.set(cat, list);
  }
  for (const list of topByCategory.values()) list.sort((a, b) => b.sold - a.sold);

  return { builtAt: Date.now(), baskets: baskets.size, weightOf, pairs, categoryOf, topByCategory, categoryName };
}

function getModel(): Model {
  if (!model || Date.now() - model.builtAt > MODEL_TTL_MS) model = buildModel();
  return model;
}

export interface Suggestion {
  productId: number;
  score: number;
  reason: 'historico' | 'categoria';
}

/**
 * Sugere produtos para quem já tem `cartProductIds` na comanda. Devolve só ids: a tela
 * resolve nome/preço no catálogo local (que já está no aparelho), então não há payload
 * pesado nem dependência de rede além desta chamada pequena.
 */
export function suggestFor(cartProductIds: number[], opts: { limit?: number; hour?: number } = {}): Suggestion[] {
  const limit = Math.min(Math.max(opts.limit ?? 6, 1), 12);
  const cart = [...new Set(cartProductIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (!cart.length) return [];

  const m = getModel();
  const period = periodOfHour(opts.hour ?? new Date().getHours());
  const inCart = new Set(cart);
  const cartCategories = new Set(
    cart.map((id) => m.categoryOf.get(id)).filter((c): c is number => c != null),
  );

  const scores = new Map<number, number>();
  for (const a of cart) {
    const base = m.weightOf.get(a) ?? 0;
    const row = m.pairs.get(a);
    if (!row || base <= 0) continue;
    for (const [b, p] of row) {
      if (inCart.has(b) || p.n < MIN_SUPPORT) continue;
      const confidence = p.w / base;
      if (confidence < MIN_CONFIDENCE) continue;
      const bWeight = m.weightOf.get(b) ?? 0;
      // lift: >1 = o par é mais frequente do que o acaso; evita sugerir só o campeão de vendas.
      const lift = m.baskets > 0 && bWeight > 0 ? confidence / (bWeight / m.baskets) : 1;
      const liftBoost = Math.sqrt(Math.min(Math.max(lift, 0.5), 4));
      // Período do dia: quanto do par aconteceu neste horário (1 a 2).
      const share = p.w > 0 ? p.period[period] / p.w : 0;
      let s = confidence * liftBoost * (1 + share);
      // Já tem item dessa categoria na comanda (ex.: já pediu bebida): não insistir.
      const cat = m.categoryOf.get(b);
      if (cat != null && cartCategories.has(cat)) s *= 0.5;
      scores.set(b, (scores.get(b) ?? 0) + s);
    }
  }

  const out: Suggestion[] = [...scores.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, limit)
    .map(([productId, score]) => ({ productId, score: Math.round(score * 1000) / 1000, reason: 'historico' as const }));

  // Pouco histórico: completa com os mais vendidos da categoria "complementar" (prato → bebida).
  if (out.length < limit) {
    const wantsDrink = [...cartCategories].some((c) => matchesAny(m.categoryName.get(c) ?? '', MAIN_KEYWORDS));
    const hasDrink = [...cartCategories].some((c) => matchesAny(m.categoryName.get(c) ?? '', DRINK_KEYWORDS));
    if (wantsDrink && !hasDrink) {
      const seen = new Set(out.map((o) => o.productId));
      for (const [cat, name] of m.categoryName) {
        if (!matchesAny(name, DRINK_KEYWORDS)) continue;
        for (const t of m.topByCategory.get(cat) ?? []) {
          if (out.length >= limit) break;
          if (inCart.has(t.productId) || seen.has(t.productId)) continue;
          seen.add(t.productId);
          out.push({ productId: t.productId, score: 0, reason: 'categoria' });
        }
      }
    }
  }
  return out;
}
