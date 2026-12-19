/** Organizador de produtos (commercial/organizer.ts): sugestões certas e banco intacto. */
import { randomUUID } from 'node:crypto';
import { resetTestDb } from './resetTestDb';
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { getSqlite, closeDb } from '../core/database/connection';
import { analisarProdutos, precoCombo } from '../modules/commercial/organizer';

let failures = 0;
function check(label: string, ok: boolean, extra: unknown = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` — ${JSON.stringify(extra)}`}`);
  if (!ok) failures++;
}

resetTestDb();
migrateUp();
runSeeds();
const db = getSqlite();
const categoria = (nome: string) => Number(
  db.prepare('INSERT INTO categories (name, uuid) VALUES (?, ?)').run(nome, randomUUID()).lastInsertRowid);
const produto = (nome: string, cat: number | null, preco: number, custo: number, o: { estoque?: number; tipo?: string } = {}) =>
  Number(db.prepare(
    `INSERT INTO products (name, category_id, unit, price_cents, cost_cents, track_stock, stock_qty, min_stock, active, product_type, uuid)
     VALUES (?, ?, 'un', ?, ?, ?, ?, 0, 1, ?, ?)`,
  ).run(nome, cat, preco, custo, o.estoque === undefined ? 0 : 1, o.estoque ?? 0, o.tipo ?? 'fisico', randomUUID()).lastInsertRowid);
const movimento = (id: number, tipo: string, qty: number, dias: number, ref: string) =>
  db.prepare(
    `INSERT INTO stock_movements (product_id, type, qty, balance_after, ref_entity, created_at, uuid)
     VALUES (?, ?, ?, 0, ?, datetime('now', ?), ?)`,
  ).run(id, tipo, qty, ref, `-${dias} days`, randomUUID());
const venda = (dias: number, itens: [number, number][]) => {
  const total = itens.reduce((s, [, p]) => s + p, 0);
  const id = db.prepare(
    `INSERT INTO sales (status, subtotal_cents, total_cents, payment_method, created_at, uuid)
     VALUES ('concluida', ?, ?, 'pix', datetime('now', ?), ?)`,
  ).run(total, total, `-${dias} days`, randomUUID()).lastInsertRowid;
  for (const [pid, preco] of itens) {
    db.prepare(
      "INSERT INTO sale_items (sale_id, product_id, product_name, qty, unit_price_cents, total_cents) VALUES (?, ?, 'x', 1, ?, ?)",
    ).run(id, pid, preco, preco);
  }
};

const bebidas = categoria('Bebidas');
const pasteis = categoria('Pastéis');
categoria('Pastel');
const refri = produto('Refrigerante lata', bebidas, 600, 280, { estoque: 5 });
const massa = produto('Massa', bebidas, 0, 80, { estoque: 500 });
const pastel = produto('Pastel de carne', pasteis, 1000, 0, { tipo: 'produzido' });
db.prepare('INSERT INTO product_recipe_items (produced_product_id, input_product_id, qty, uuid) VALUES (?, ?, 1, ?)').run(pastel, massa, randomUUID());
produto('Pastel de queijo', null, 1000, 300);
produto('Sorvete de uva', null, 800, 300);
produto('Zyx', bebidas, 900, 950);
produto('zyx ', pasteis, 900, 100);
const velho = produto('Enfeite', bebidas, 500, 200, { estoque: 10 });
const agua = produto('Agua mineral', bebidas, 400, 100);

movimento(velho, 'entrada', 10, 90, 'purchase');
movimento(refri, 'saida', 32, 5, 'sale');
movimento(refri, 'entrada', 2, 4, 'sale_return');
for (let d = 1; d <= 6; d++) {
  venda(d, [[pastel, 1000], [refri, 600]]);
  venda(d, [[agua, 400]]);
}
venda(40, [[agua, 400]]);
// 4 coincidências em 34 vendas de cada um: não é combo.
const martelo = produto('Martelo', bebidas, 2000, 500);
const sabao = produto('Sabao', bebidas, 1000, 300);
for (let n = 0; n < 4; n++) venda(3, [[martelo, 2000], [sabao, 1000]]);
for (let n = 0; n < 30; n++) {
  venda(3, [[martelo, 2000]]);
  venda(3, [[sabao, 1000]]);
}
for (let n = 0; n < 300; n++) venda(3, [[agua, 400]]);

const mudancas = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
const antes = mudancas();
const r = analisarProdutos(db);
const sugestao = (nome: string) => r.categorias.semCategoria.find((x) => x.produto === nome)?.categoria;
check('produto parecido herda a categoria da loja', sugestao('Pastel de queijo') === 'Pastéis', r.categorias);
check('sem parecido, usa o nome do produto', sugestao('Sorvete de uva') === 'Sorvetes', r.categorias);
check('Pastéis e Pastel são a mesma categoria', r.categorias.repetidas.length === 1, r.categorias.repetidas);
check('nome repetido é apontado', r.cadastro.repetidos.length === 1, r.cadastro.repetidos);
check('custo maior que o preço é apontado', r.cadastro.prejuizo.length === 1 && r.cadastro.prejuizo[0].name === 'Zyx', r.cadastro.prejuizo);
check('insumo sem preço não é erro', !r.cadastro.semPreco.some((p) => p.name === 'Massa'), r.cadastro.semPreco);
check('custo do produzido vem da ficha', !r.cadastro.semCusto.some((p) => p.name.startsWith('Pastel de carne')), r.cadastro.semCusto);
// 32 saíram e 2 voltaram em 30 dias = 1 por dia; tem 5, dura 5 dias; 15 dias pedem mais 10.
const c = r.estoque.comprar.find((x) => x.produto === 'Refrigerante lata');
check('compra: dura 5 dias, pedir 10', c?.dura === 5 && c?.comprar === 10, r.estoque.comprar);
check('parado há 90 dias', r.estoque.parados.length === 1 && r.estoque.parados[0].valor === 2000, r.estoque.parados);
check('combo sugerido pelas vendas, coincidência fica de fora', r.combos.combos.length === 1 && r.combos.combos[0].juntos === 6, r.combos);
// 16,00 com 8% de desconto = 14,72, vira 14,50; custo 3,60, margem 75%.
check('preço e margem do combo', r.combos.combos[0]?.preco === 1450 && r.combos.combos[0]?.margem === 75, r.combos.combos);
check('preço sempre respeita o desconto', [300, 999, 1600, 2137, 5000].every((s) => precoCombo(s) <= s * 0.92));
check('não grava nada no banco', mudancas() === antes);
closeDb();
console.log(failures ? `\n${failures} falha(s)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);
