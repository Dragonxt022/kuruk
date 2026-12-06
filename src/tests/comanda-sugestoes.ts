/**
 * Sugestões de venda da comanda (análise de cesta sobre o histórico da loja).
 * Roda direto sobre o serviço, num banco descartável — sem servidor HTTP.
 *
 *   node scripts/test-isolated.js src/tests/comanda-sugestoes.ts
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { migrateUp } from '../core/database/migrator';
import { getSqlite, closeDb } from '../core/database/connection';
import { suggestFor, resetSuggestionModel, periodOfHour } from '../modules/comandas/suggestions';

let failures = 0;
function check(label: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

function assertDiscardable(): void {
  const alvo = process.env.KURUK_DB_PATH;
  if (!alvo) throw new Error('KURUK_DB_PATH não definida. Rode via scripts/test-isolated.js.');
  if (path.resolve(alvo) === path.resolve(process.cwd(), 'database', 'kuruk.db')) {
    throw new Error('Recusado: KURUK_DB_PATH aponta para o banco de dev.');
  }
}

function main(): void {
  assertDiscardable();
  migrateUp();
  const db = getSqlite();

  const cat = (name: string): number =>
    Number(db.prepare('INSERT INTO categories (name, uuid) VALUES (?, ?)').run(name, randomUUID()).lastInsertRowid);
  const prod = (name: string, categoryId: number): number =>
    Number(db.prepare('INSERT INTO products (name, category_id, uuid) VALUES (?, ?, ?)').run(name, categoryId, randomUUID()).lastInsertRowid);

  const salgados = cat('Salgados');
  const bebidas = cat('Bebidas');
  const pastel = prod('Pastel de carne', salgados);
  const coxinha = prod('Coxinha', salgados);
  const suco = prod('Suco de laranja', bebidas);
  const refri = prod('Refrigerante lata', bebidas);
  const agua = prod('Água', bebidas);

  let comandaN = 0;
  const comanda = (productIds: number[], opts: { hour?: number; cancelada?: boolean } = {}): void => {
    comandaN++;
    const cid = Number(
      db.prepare("INSERT INTO comandas (status, uuid) VALUES (?, ?)")
        .run(opts.cancelada ? 'cancelada' : 'fechada', randomUUID()).lastInsertRowid,
    );
    for (const pid of productIds) {
      db.prepare(
        `INSERT INTO comanda_items (comanda_id, product_id, product_name, qty, unit_price_cents, uuid, updated_at)
         VALUES (?, ?, 'x', 1, 500, ?, datetime('now', '-2 days'))`,
      ).run(cid, pid, randomUUID());
    }
  };

  // Histórico: pastel quase sempre sai com suco, às vezes com refri; coxinha com água.
  for (let i = 0; i < 12; i++) comanda([pastel, suco]);
  for (let i = 0; i < 4; i++) comanda([pastel, refri]);
  for (let i = 0; i < 6; i++) comanda([coxinha, agua]);
  for (let i = 0; i < 2; i++) comanda([pastel, agua]); // abaixo do suporte mínimo → ignorado
  for (let i = 0; i < 20; i++) comanda([pastel, suco], { cancelada: true }); // cancelada não conta

  resetSuggestionModel();
  const s = suggestFor([pastel]);
  check('pastel sugere o par mais frequente primeiro (suco)', s[0]?.productId === suco, JSON.stringify(s));
  check('pastel também sugere refri (menos frequente, depois do suco)', s[1]?.productId === refri);
  check('par com suporte baixo (água) não é sugerido por histórico',
    !s.some((x) => x.productId === agua && x.reason === 'historico'));
  check('comanda cancelada não influencia o ranking', s[0]?.score !== undefined && s[0].score < 5);
  check('não sugere o que já está na comanda', !suggestFor([pastel, suco]).some((x) => x.productId === suco));
  check('já tem bebida: bebida restante é penalizada (suco já pedido → refri cai abaixo de 0,5×)',
    (suggestFor([pastel, suco]).find((x) => x.productId === refri)?.score ?? 0) <
      (s.find((x) => x.productId === refri)?.score ?? 0));
  check('coxinha sugere água', suggestFor([coxinha])[0]?.productId === agua);
  check('comanda vazia não sugere nada', suggestFor([]).length === 0);
  check('ids inválidos são ignorados', suggestFor([NaN, -1, 0] as number[]).length === 0);
  check('períodos do dia', periodOfHour(9) === 'manha' && periodOfHour(12) === 'almoco' &&
    periodOfHour(16) === 'tarde' && periodOfHour(21) === 'noite');

  // Loja nova: produto sem histórico de pares cai nas regras por categoria (salgado → bebida).
  const esfiha = prod('Esfiha', salgados);
  comanda([esfiha]);
  resetSuggestionModel();
  const frio = suggestFor([esfiha]);
  check('sem histórico: sugere bebidas mais vendidas por categoria',
    frio.length > 0 && frio.every((x) => x.reason === 'categoria') && frio.some((x) => x.productId === suco),
    JSON.stringify(frio));

  closeDb();
  if (failures) {
    console.error(`\n${failures} verificação(ões) falharam.`);
    process.exit(1);
  }
  console.log('\nTodas as verificações passaram.');
}

main();
