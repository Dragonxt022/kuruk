import { comandaItemRepository } from './repositories/ComandaRepository';

/**
 * Observações prontas por produto ("Sem cebola" no hambúrguer, "Sem gelo" no suco).
 *
 * Junta três fontes, da mais certeira para a mais genérica:
 *   1. o que a própria loja já escreveu naquele produto (vale para todos os aparelhos);
 *   2. os ingredientes do produto (descrição e ficha técnica) → "Sem <ingrediente>";
 *   3. o que a loja escreve na categoria e regras pelo tipo do produto.
 *
 * Só leitura e tudo local: nada de tabela nova nem de serviço externo.
 */

const WINDOW_DAYS = 365;
const MAX_ROWS = 20_000;
const MODEL_TTL_MS = 5 * 60_000;
const MAX_LEARNED = 5;
const MAX_CHIPS = 10;
/** Texto visto numa comanda só costuma ser recado avulso (nome, "mesa 3"): não vira botão. */
const MIN_ORDERS_PRODUCT = 2;
const MIN_ORDERS_CATEGORY = 3;

export function normNote(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const accents = (s: string): number => s.normalize('NFD').length - s.length;

/** Quebra a observação em partes e uniformiza a escrita: "1x s/ cebola." → "Sem cebola". */
export function splitNote(note: string): string[] {
  return note.split(/[,;\n]/)
    .map((raw) => raw.trim()
      .replace(/^\d+\s*x\s+/i, '')
      .replace(/^s\/\s*/i, 'sem ')
      .replace(/^c\/\s*/i, 'com ')
      .replace(/[.!\s]+$/, '')
      .replace(/\s+/g, ' '))
    // Número (telefone, mesa, senha) e alergia são daquele cliente, não da casa.
    .filter((p) => p.length >= 3 && p.length <= 30 && !/\d/.test(p) && !/alerg/i.test(p))
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1));
}

interface Learned { text: string; orders: number }
interface Counter { forms: Map<string, number>; orders: Set<number> }
interface Model { builtAt: number; byProduct: Map<number, Learned[]>; byCategory: Map<number, Learned[]> }

let model: Model | null = null;

/** Invalida o cache (usado quando uma observação é gravada e em testes). */
export function resetNoteModel(): void {
  model = null;
}

function count(target: Map<number, Map<string, Counter>>, id: number, text: string, comandaId: number): void {
  let notes = target.get(id);
  if (!notes) { notes = new Map(); target.set(id, notes); }
  const key = normNote(text);
  let c = notes.get(key);
  if (!c) { c = { forms: new Map(), orders: new Set() }; notes.set(key, c); }
  c.orders.add(comandaId);
  c.forms.set(text, (c.forms.get(text) ?? 0) + 1);
}

function rank(source: Map<number, Map<string, Counter>>, minOrders: number): Map<number, Learned[]> {
  const out = new Map<number, Learned[]>();
  for (const [id, notes] of source) {
    const list = [...notes.values()]
      .filter((c) => c.orders.size >= minOrders)
      .sort((a, b) => b.orders.size - a.orders.size)
      // A grafia mais usada vence ("Sem açúcar" e "sem acucar" são a mesma coisa); no empate, a acentuada.
      .map((c) => ({ text: [...c.forms.entries()].sort((a, b) => b[1] - a[1] || accents(b[0]) - accents(a[0]))[0]![0], orders: c.orders.size }));
    if (list.length) out.set(id, list);
  }
  return out;
}

function buildModel(): Model {
  const rows = comandaItemRepository.raw(
    `SELECT ci.comanda_id AS cid, ci.product_id AS pid, p.category_id AS cat, ci.notes AS notes
       FROM comanda_items ci
       JOIN products p ON p.id = ci.product_id
      WHERE ci.deleted_at IS NULL AND ci.voided_at IS NULL
        AND ci.notes IS NOT NULL AND TRIM(ci.notes) <> ''
        -- texto digitado pelo cliente no QR não pode virar botão na tela do garçom
        AND ci.origem <> 'cliente_qr'
        AND ci.updated_at >= datetime('now', ?)
        -- a observação é copiada para os complementos do grupo: conta só no item principal
        AND (ci.line_group_uuid IS NULL
             OR ci.id = (SELECT MIN(x.id) FROM comanda_items x
                          WHERE x.comanda_id = ci.comanda_id AND x.line_group_uuid = ci.line_group_uuid
                            AND x.deleted_at IS NULL))
      ORDER BY ci.id DESC
      LIMIT ${MAX_ROWS}`,
    `-${WINDOW_DAYS} days`,
  ) as { cid: number; pid: number; cat: number | null; notes: string }[];

  const products = new Map<number, Map<string, Counter>>();
  const categories = new Map<number, Map<string, Counter>>();
  for (const r of rows) {
    for (const text of splitNote(r.notes)) {
      count(products, r.pid, text, r.cid);
      if (r.cat != null) count(categories, r.cat, text, r.cid);
    }
  }
  return {
    builtAt: Date.now(),
    byProduct: rank(products, MIN_ORDERS_PRODUCT),
    byCategory: rank(categories, MIN_ORDERS_CATEGORY),
  };
}

function getModel(): Model {
  if (!model || Date.now() - model.builtAt > MODEL_TTL_MS) model = buildModel();
  return model;
}

/** Ingredientes que o cliente costuma mandar tirar, escritos como aparecem no botão. */
const INGREDIENTS = [
  'cebola', 'tomate', 'alface', 'picles', 'maionese', 'ketchup', 'mostarda', 'queijo', 'cheddar',
  'catupiry', 'bacon', 'presunto', 'ovo', 'milho', 'ervilha', 'azeitona', 'orégano', 'pimenta', 'pimentão',
  'alho', 'coentro', 'salsinha', 'cheiro-verde', 'batata palha', 'vinagrete', 'farofa', 'feijão', 'salada',
  'granola', 'leite condensado', 'leite em pó', 'banana', 'morango', 'amendoim', 'paçoca', 'chantilly',
  'calda', 'canela', 'açúcar', 'gelo', 'hortelã', 'limão',
];

/** Regras por tipo de produto. A primeira que casar vale, por isso a ordem importa. */
const KINDS: { words: string[]; notes: string[] }[] = [
  { words: ['acai', 'sorvete', 'sobremesa', 'milk', 'sundae', 'doce', 'bolo'],
    notes: ['Sem cobertura', 'Cobertura à parte', 'Capricha', 'Com colher extra'] },
  { words: ['cerveja', 'chopp', 'long neck'], notes: ['Bem gelada', 'Trazer copo', 'Sem copo', 'Trazer depois'] },
  { words: ['cafe', 'cappuccino', 'cha'], notes: ['Sem açúcar', 'Com adoçante', 'Forte', 'Fraco', 'Com leite', 'Trazer depois'] },
  { words: ['suco', 'vitamina', 'limonada', 'drink', 'caipirinha'],
    notes: ['Sem açúcar', 'Pouco açúcar', 'Com adoçante', 'Sem gelo', 'Pouco gelo', 'Com leite', 'Trazer junto com a comida'] },
  { words: ['refriger', 'refri', 'agua', 'bebida', 'coca', 'guarana', 'energetico'],
    notes: ['Sem gelo', 'Com gelo e limão', 'Bem gelado', 'Trazer copo', 'Trazer junto com a comida'] },
  { words: ['pizza', 'esfiha', 'esfirra'],
    notes: ['Sem cebola', 'Sem azeitona', 'Sem orégano', 'Bem assada', 'Massa fina', 'Borda simples'] },
  { words: ['hambur', 'burger', 'x-', 'lanche', 'sanduiche', 'hot dog', 'cachorro', 'artesanal'],
    notes: ['Sem cebola', 'Sem salada', 'Sem maionese', 'Ao ponto', 'Bem passado', 'Mal passado', 'Molho à parte', 'Cortar ao meio'] },
  { words: ['carne', 'picanha', 'bife', 'file', 'espet', 'churrasc', 'contra', 'costela'],
    notes: ['Ao ponto', 'Bem passado', 'Mal passado', 'Sem sal', 'Molho à parte', 'Cortar em tiras'] },
  { words: ['salgad', 'pastel', 'coxinha', 'porc', 'batata', 'frit', 'empada'],
    notes: ['Bem quente', 'Bem frito', 'Pouco sal', 'Sem sal', 'Molho à parte', 'Cortar ao meio'] },
  { words: ['prato', 'marmit', 'executivo', 'refeic', 'almoco', 'macarr', 'massa', 'frango', 'peixe'],
    notes: ['Sem cebola', 'Sem salada', 'Salada à parte', 'Pouco sal', 'Molho à parte', 'Dividir em dois pratos'] },
];
const GENERIC = ['Capricha', 'Trazer primeiro', 'Trazer depois', 'Molho à parte', 'Dividir em dois'];

/** Palavra inteira (com plural): "ovo" não casa com "novo", e "cha" não casa com "chantilly". */
function hasWord(text: string, word: string): boolean {
  const w = normNote(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${w}(s|es)?($|[^a-z0-9])`).test(text);
}

/** Início de palavra, para os radicais das regras ("hambur" → hambúrguer, hamburgueria). */
function startsWord(text: string, stem: string): boolean {
  return stem.length <= 4 && !stem.endsWith('-')
    ? hasWord(text, stem)
    : new RegExp(`(^|[^a-z0-9])${stem}`).test(text);
}

function kindNotes(name: string, category: string): string[] {
  // O nome do produto decide antes da categoria: "Suco" dentro de "Lanches" é bebida.
  for (const text of [normNote(name), normNote(category)]) {
    const kind = KINDS.find((k) => k.words.some((w) => startsWord(text, w)));
    if (kind) return kind.notes;
  }
  return GENERIC;
}

export interface NoteSuggestions {
  /** Já usadas neste produto, da mais repetida para a menos. */
  learned: string[];
  /** Pelos ingredientes, pela categoria e pelo tipo do produto. */
  suggested: string[];
}

export function suggestNotes(productIds: number[]): Record<number, NoteSuggestions> {
  const ids = [...new Set(productIds.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
  if (!ids.length) return {};
  const ph = ids.map(() => '?').join(',');
  const products = comandaItemRepository.raw(
    `SELECT p.id, p.name, p.description, p.category_id, c.name AS category
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id IN (${ph})`, ...ids,
  ) as { id: number; name: string; description: string | null; category_id: number | null; category: string | null }[];
  const recipe = new Map<number, string[]>();
  for (const r of comandaItemRepository.raw(
    `SELECT r.produced_product_id AS id, i.name FROM product_recipe_items r
       JOIN products i ON i.id = r.input_product_id
      WHERE r.deleted_at IS NULL AND r.produced_product_id IN (${ph}) ORDER BY r.sort_order`, ...ids,
  ) as { id: number; name: string }[]) recipe.set(r.id, [...(recipe.get(r.id) ?? []), r.name]);

  const m = getModel();
  const out: Record<number, NoteSuggestions> = {};
  for (const p of products) {
    const seen = new Set<string>();
    const pick = (list: string[], max: number): string[] => {
      const picked: string[] = [];
      for (const text of list) {
        if (picked.length >= max) break;
        if (seen.has(normNote(text))) continue;
        seen.add(normNote(text));
        picked.push(text);
      }
      return picked;
    };
    const learned = pick((m.byProduct.get(p.id) ?? []).map((l) => l.text), MAX_LEARNED);

    const name = normNote(p.name);
    const composition = normNote([p.description ?? '', ...(recipe.get(p.id) ?? [])].join(' , '));
    const known = INGREDIENTS.filter((i) => hasWord(composition, i));
    const without = known
      // O que dá nome ao produto não se tira: "Suco de morango" sem morango não existe.
      .filter((i) => !hasWord(name, i))
      .map((i) => `Sem ${i}`);
    // Composição cadastrada: não oferece tirar o que o produto não leva (açúcar e gelo podem
    // não estar escritos e continuam valendo).
    const absent = new Set(known.length < 2 ? [] : INGREDIENTS
      .filter((i) => !known.includes(i) && i !== 'açúcar' && i !== 'gelo').map((i) => `Sem ${i}`));
    const byKind = kindNotes(p.name, p.category ?? '').filter((t) => !absent.has(t));
    const category = p.category_id == null ? [] : (m.byCategory.get(p.category_id) ?? []).map((l) => l.text);
    const suggested = pick(
      [...without.slice(0, 5), ...category.slice(0, 3), ...byKind],
      MAX_CHIPS - learned.length,
    );
    out[p.id] = { learned, suggested };
  }
  return out;
}
