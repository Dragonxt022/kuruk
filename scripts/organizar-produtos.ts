/**
 * Organizador de produtos pelo terminal: gera uma página HTML com as mesmas sugestões da
 * tela Organizar produtos. Só LÊ o banco (aberto em modo somente leitura).
 *
 *   node scripts/kuruk organizar-produtos
 *   npx tsx scripts/organizar-produtos.ts [banco.db] [--saida=arquivo.html]
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  analisarProdutos, DIAS_COMPRA, DIAS_PARADO, HISTORICO_MINIMO, JANELA_COMBO, type Analise, type SugestaoCombo,
} from '../src/modules/commercial/organizer';

type Celula = string | number;

const esc = (s: Celula): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
const brl = (c: number): string => `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (n: number): string => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const dias = (n: number): string => `${n} ${n === 1 ? 'dia' : 'dias'}`;

function gerarHtml(r: Analise): string {
  const tabela = (cols: string[], linhas: Celula[][]): string => `<div class="rolar"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
    linhas.map((l) => `<tr>${l.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const bloco = (titulo: string, dica: string, n: number, corpo: string): string => (n ? `<h3>${titulo} <b>${n}</b></h3><p>${dica}</p>${corpo}` : '');
  const lista = (itens: string[]): string => `<ul>${itens.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
  const secao = (titulo: string, partes: string[], vazio: string): string => `<section><h2>${titulo}</h2>${partes.join('') || `<p class="ok">${vazio}</p>`}</section>`;
  const { categorias: c, cadastro: k, estoque: e, combos: m } = r;
  const colsCombo = ['Combo', 'Separado', 'Preço sugerido', 'Margem'];
  const linhaCombo = (x: SugestaoCombo): Celula[] => [x.produtos, brl(x.separado), brl(x.preco), x.margem === null ? 'falta custo' : `${x.margem}%`];
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Organizador de produtos</title><style>
body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;background:#f5f3f1;color:#26221f;margin:0;padding:32px 16px}
main{max-width:920px;margin:auto}h1{margin:0 0 4px;font-size:28px}
section{background:#fff;border:1px solid #e6e0da;border-radius:12px;padding:20px 24px;margin-top:20px}
h2{margin:0 0 8px;font-size:21px;color:#a85400}h3{margin:20px 0 2px;font-size:16px}
h3 b{background:#fdebd9;color:#a85400;border-radius:99px;padding:1px 9px;font-size:13px}
p{margin:2px 0 10px;color:#665e57}.ok{color:#14734a}.rolar{overflow-x:auto}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #eee8e2}
th{font-size:13px;color:#665e57}td{font-variant-numeric:tabular-nums}ul{margin:4px 0;padding-left:20px}
</style></head><body><main>
<h1>Organizador de produtos</h1><p>${r.totalProdutos} produtos ativos, ${dias(r.diasHistorico)} de vendas. São sugestões: nada foi alterado no sistema.</p>
${secao('Categorias', [
    bloco('Produtos sem categoria', 'Onde cada um deve ficar.', c.semCategoria.length,
      tabela(['Produto', 'Categoria sugerida', 'Motivo'], c.semCategoria.map((x) => [x.produto, x.categoria ?? '—', x.motivo]))),
    bloco('Categorias repetidas', 'Parecem ser a mesma: junte em uma só.', c.repetidas.length, lista(c.repetidas.map((g) => [g.manter, ...g.juntar].map((x) => x.name).join(' / ')))),
    bloco('Categorias vazias', 'Nenhum produto ativo usa.', c.vazias.length, lista(c.vazias.map((x) => x.name))),
  ], 'Tudo em ordem.')}
${secao('Cadastro', [
    bloco('Vendidos sem lucro', 'O custo é igual ou maior que o preço.', k.prejuizo.length,
      tabela(['Produto', 'Preço', 'Custo'], k.prejuizo.map((x) => [x.name, brl(x.preco), brl(x.custo)]))),
    bloco('Sem preço', 'Não dá para vender assim.', k.semPreco.length, lista(k.semPreco.map((x) => x.name))),
    bloco('Sem custo', 'O lucro mostrado nos relatórios fica maior que o real.', k.semCusto.length, lista(k.semCusto.map((x) => x.name))),
    bloco('Produtos repetidos', 'Mesmo nome cadastrado mais de uma vez.', k.repetidos.length, lista(k.repetidos.map((g) => g.map((x) => x.name).join(' / ')))),
  ], 'Tudo em ordem.')}
${secao('Estoque', [
    e.poucoHistorico ? `<p>Há menos de ${HISTORICO_MINIMO} dias de vendas: ainda não dá para calcular o ritmo de saída.</p>` : '',
    bloco('Comprar', `Acabando. A quantidade cobre cerca de ${DIAS_COMPRA} dias.`, e.comprar.length,
      tabela(['Produto', 'Tem', 'Dura', 'Comprar'], e.comprar.map((x) => [
        x.produto, `${num(x.tem)} ${x.unidade}`, x.dura === null ? '—' : dias(x.dura), `${num(x.comprar)} ${x.unidade}`]))),
    bloco('Parados', `Sem venda há ${DIAS_PARADO} dias ou mais.`, e.parados.length,
      tabela(['Produto', 'Tem', 'Dinheiro parado'], e.parados.map((x) => [x.produto, `${num(x.tem)} ${x.unidade}`, brl(x.valor)]))),
    bloco('Estoque mínimo sugerido', 'Estão sem mínimo, então o sistema não avisa quando acabam.', e.minimos.length,
      tabela(['Produto', 'Mínimo'], e.minimos.map((x) => [x.produto, `${num(x.minimo)} ${x.unidade}`]))),
  ].filter(Boolean), 'Nada acabando nem parado.')}
${secao('Combos', [
    bloco('Saem juntos de verdade', `Pelas vendas dos últimos ${JANELA_COMBO} dias. Frequência: de cada 100 vendas do menos vendido, quantas levam os dois.`, m.combos.length,
      tabela([...colsCombo, 'Vendas juntas', 'Frequência'], m.combos.map((x) => [...linhaCombo(x), x.juntos ?? 0, `${Math.round((x.parte ?? 0) * 100)}%`]))),
    bloco('Ideias para testar', 'Ainda não há vendas suficientes: comida com bebida, pela categoria.', m.ideias.length,
      tabela(colsCombo, m.ideias.map(linhaCombo))),
  ], 'Nenhum par forte o bastante por enquanto.')}
${secao('O que mais fatura', [
    bloco('Curva ABC, 90 dias', 'A: não pode faltar. B: acompanhe. C: avalie se vale manter.', r.abc.length,
      tabela(['Classe', 'Produto', 'Vendido', 'Parte'], r.abc.map((x) => [x.classe, x.produto, brl(x.total), `${num(x.parte)}%`]))),
  ], 'Ainda não há vendas.')}
</main></body></html>`;
}

function main(): void {
  const args = process.argv.slice(2);
  const raiz = path.join(__dirname, '..');
  const banco = path.resolve(args.find((a) => !a.startsWith('--')) ?? process.env.KURUK_DB_PATH ?? path.join(raiz, 'database', 'kuruk.db'));
  const saida = path.resolve(args.find((a) => a.startsWith('--saida='))?.slice(8) ?? path.join(raiz, 'relatorios', 'organizar-produtos.html'));
  if (!fs.existsSync(banco)) {
    console.error(`Banco não encontrado: ${banco}`);
    process.exit(1);
  }
  const db = new Database(banco, { readonly: true, fileMustExist: true });
  let r: Analise;
  try { r = analisarProdutos(db); } finally { db.close(); }
  fs.mkdirSync(path.dirname(saida), { recursive: true });
  fs.writeFileSync(saida, gerarHtml(r), 'utf8');
  console.log(`Sem categoria: ${r.categorias.semCategoria.length} | Comprar: ${r.estoque.comprar.length} | Parados: ${r.estoque.parados.length} | Combos: ${r.combos.combos.length || `${r.combos.ideias.length} ideia(s)`}`);
  console.log(`Relatório: ${saida}`);
}

main();
