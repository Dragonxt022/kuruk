/**
 * Mapa de ícones do produto sem foto (public/js/icone-produto.js).
 *
 * O script roda no navegador; aqui ele é carregado num contexto isolado (vm) com um `window`
 * falso, do mesmo jeito que a página o carrega. Cobre: casos certos por ramo de loja, acento,
 * maiúscula e plural, prioridade em nomes com várias palavras, falsos positivos (palavra dentro
 * de outra, duplo sentido) e nomes sem correspondência — que devem continuar com a imagem
 * "sem foto" de sempre.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const RAIZ = path.resolve(__dirname, '..', '..');
const ARQUIVO_APP = path.join(RAIZ, 'src', 'public', 'js', 'icone-produto.js');
const ARQUIVO_NUVEM = path.join(RAIZ, 'cloud', 'src', 'public', 'js', 'icone-produto.js');

interface Api {
  chave: (nome: unknown, categoria?: unknown) => string | null;
  icone: (nome: unknown, categoria?: unknown) => string;
  desenhos: string[];
}

const codigo = readFileSync(ARQUIVO_APP, 'utf8');
const janela: Record<string, unknown> = {};
vm.runInNewContext(codigo, { window: janela, Map, String, Object });
const api = janela.KurukIconeProduto as Api;

let falhas = 0;
let total = 0;
function check(rotulo: string, ok: boolean, extra = ''): void {
  total++;
  if (!ok) {
    falhas++;
    console.log(`FAIL  ${rotulo}${extra ? ` — ${extra}` : ''}`);
  }
}
function espera(nome: string, desenho: string | null, categoria?: string): void {
  const r = api.chave(nome, categoria);
  check(`"${nome}"${categoria ? ` [${categoria}]` : ''} → ${desenho ?? 'sem ícone'}`, r === desenho, `veio ${r ?? 'sem ícone'}`);
}

// ─── Casos certos, um ou mais por ramo ───
const certos: [string, string][] = [
  ['Suco de laranja', 'copo'], ['Refrigerante 2L', 'copo'], ['Coca-Cola 350ml', 'copo'], ['Açaí 500ml', 'copo'],
  ['Café expresso', 'xicara'], ['Chocolate quente', 'xicara'], ['Cerveja Heineken long neck', 'cerveja'],
  ['Vinho tinto seco', 'taca'], ['Água mineral sem gás', 'garrafa'], ['Água com gás', 'garrafa'],
  ['Leite integral 1L', 'leite'], ['X-Salada', 'hamburguer'], ['X Bacon', 'hamburguer'], ['Lanche natural', 'hamburguer'],
  ['Cachorro quente', 'hamburguer'], ['Pizza calabresa', 'pizza'], ['Coxinha de frango', 'salgado'],
  ['Pão francês', 'pao'], ['Pão de queijo', 'pao'], ['Bolo de cenoura', 'bolo'], ['Sorvete de morango', 'sorvete'],
  ['Bala de goma', 'doce'], ['Bolacha recheada', 'biscoito'], ['Batata frita grande', 'porcao'],
  ['Marmitex média', 'prato'], ['Picanha na chapa', 'carne'], ['Peito de frango', 'frango'], ['Temaki de salmão', 'peixe'],
  ['Ovos brancos dúzia', 'ovo'], ['Banana prata kg', 'fruta'], ['Tomate italiano', 'legume'], ['Arroz tipo 1 5kg', 'graos'],
  ['Saco de gelo 5kg', 'gelo'], ['Caldo de cana', 'copo'],
  // farmácia e higiene
  ['Dipirona 500mg', 'remedio'], ['Curativo adesivo', 'curativo'], ['Termômetro digital', 'termometro'],
  ['Escova de dente macia', 'dente'], ['Creme dental 90g', 'dente'], ['Shampoo anticaspa', 'frasco'],
  ['Sabonete líquido', 'frasco'], ['Detergente neutro', 'limpeza'], ['Água sanitária 1L', 'limpeza'],
  // maquiagem e beleza
  ['Batom matte vermelho', 'batom'], ['Esmalte cremoso', 'esmalte'], ['Perfume feminino 100ml', 'perfume'],
  ['Pente fino', 'pente'], ['Pó compacto', 'batom'],
  // acessórios e bijuteria
  ['Brinco de argola', 'joia'], ['Anel prata', 'anel'], ['Relógio digital', 'relogio'], ['Óculos de sol', 'oculos'],
  ['Bolsa de maquiagem', 'bolsa'], ['Mochila escolar', 'mochila'], ['Carteira masculina', 'carteira'], ['Boné aba reta', 'chapeu'],
  // utilidades domésticas
  ['Bacia plástica 10L', 'bacia'], ['Balde 20 litros', 'balde'], ['Panela de pressão 4,5L', 'panela'],
  ['Garfo inox', 'talher'], ['Vassoura de pelo', 'vassoura'], ['Lâmpada LED 9W', 'lampada'], ['Pilha AA', 'pilha'],
  // roupa e calçado
  ['Camiseta básica', 'camiseta'], ['Calça jeans skinny', 'calca'], ['Vestido longo', 'vestido'], ['Tênis de corrida', 'calcado'],
  ['Chinelo', 'calcado'],
  // papelaria
  ['Caderno 10 matérias', 'caderno'], ['Caneta azul', 'lapis'], ['Lápis de cor 12 cores', 'lapis'], ['Régua 30cm', 'regua'],
  ['Tesoura sem ponta', 'tesoura'], ['Livro infantil', 'livro'],
  // ferramentas
  ['Martelo unha', 'martelo'], ['Chave de fenda', 'ferramenta'], ['Alicate universal', 'ferramenta'], ['Cadeado 30mm', 'cadeado'],
  // eletrônicos
  ['Celular Samsung', 'celular'], ['Fone de ouvido bluetooth', 'fone'], ['Carregador turbo', 'tomada'], ['Cabo USB tipo C', 'tomada'],
  ['Mouse sem fio', 'mouse'], ['Teclado gamer', 'teclado'], ['Notebook 15 polegadas', 'notebook'], ['Smart TV 50', 'tela'],
  ['Caixa de som portátil', 'som'], ['Controle de PS5', 'controle'],
  // pet, brinquedos, casa
  ['Ração para cães 15kg', 'pet'], ['Areia sanitária para gatos', 'pet'], ['Boneca de pano', 'brinquedo'],
  ['Quebra-cabeça 500 peças', 'brinquedo'], ['Bola de futebol', 'bola'], ['Buquê de rosas', 'flor'],
  ['Muda de suculenta', 'planta'], ['Botijão de gás P13', 'fogo'],
];
for (const [nome, desenho] of certos) espera(nome, desenho);

// ─── Acento, maiúscula, plural ───
espera('SUCO', 'copo');
espera('sucos naturais', 'copo');
espera('Pão', 'pao');
espera('PAES DOCES', 'pao');
espera('Pães', 'pao');
espera('pasteis de carne', 'salgado');
espera('Pastéis', 'salgado');
espera('Limões', 'fruta');
espera('Batons', 'batom');
espera('Anéis de prata', 'anel');
espera('Sanduíches', 'hamburguer');
espera('flores do campo', 'flor');
espera('cafe', 'xicara');

// ─── Prioridade: vale o produto (primeira palavra reconhecida), expressão ganha da palavra ───
espera('Suco de laranja', 'copo');
espera('Bolsa de maquiagem', 'bolsa');
espera('Maquiagem na bolsa', 'batom');
espera('Bolo de chocolate', 'bolo');
espera('Sorvete de chocolate', 'sorvete');
espera('Batata frita', 'porcao');
espera('Batata inglesa', 'legume');
espera('Cachorro quente', 'hamburguer');
espera('Caixa de som', 'som');
espera('Pasta de dente', 'dente');
espera('Salada de fruta', 'fruta');
espera('Salada caesar', 'prato');
espera('Prato feito', 'prato');
espera('Peito de frango grelhado', 'frango');

// ─── Categoria ajuda só quando o nome não diz nada ───
espera('Del Valle uva 1L', 'fruta');
espera('Kuat 2L', 'copo', 'Bebidas');
espera('Especial da casa', 'hamburguer', 'Lanches');
espera('Pizza de chocolate', 'pizza', 'Sobremesas');
espera('Item 123', null, 'Diversos');
espera('Torta de frango', null, 'Salgados'); // nome bloqueado não cai na categoria

// ─── Falsos positivos ───
espera('Bolota', null);
espera('Pãozinho', null); // diminutivo não é plural: fica com a imagem de sempre
espera('Abolição', null);
espera('Colares', 'joia');
espera('Cabo de vassoura', null);
espera('Capa de celular', null);
espera('Torta de limão', null);
espera('Molho de tomate', null);
espera('Forma de bolo', null);
espera('Manga longa', null);
espera('Jogo de panelas', null);
espera('Massa de pizza', null);
espera('Pasta de amendoim', null);
espera('Meia pizza', null);
espera('Agulha de crochê', null);

// ─── Sem correspondência e entradas estranhas ───
espera('Produto teste', null);
espera('Serviço de instalação', null);
espera('ABC-123', null);
espera('', null);
check('null/undefined não quebram', api.chave(null) === null && api.chave(undefined, undefined) === null);
check('número no nome não quebra', api.chave(12345 as unknown as string) === null);

// ─── SVG gerado ───
const svg = api.icone('Suco de laranja');
check('ícone é um SVG em currentColor', svg.startsWith('<svg') && svg.includes('stroke="currentColor"'));
check('ícone é decorativo para leitor de tela', svg.includes('aria-hidden="true"'));
check('sem correspondência devolve vazio', api.icone('Produto teste') === '');
const malicioso = api.icone('<img src=x onerror=alert(1)> suco');
check('o nome do produto nunca entra no SVG', malicioso !== '' && !malicioso.includes('onerror') && !malicioso.includes('<img'));
check('todo desenho do mapa existe', certos.every(([, d]) => api.desenhos.includes(d)));
check('cada ícone é pequeno (leve)', certos.every(([n]) => api.icone(n).length < 3000));

// ─── Barato para a lista do PDV ───
const nomes = Array.from({ length: 5000 }, (_, i) => `Produto ${i} suco de uva ${i % 7}`);
let t = performance.now();
for (const n of nomes) api.icone(n, 'Bebidas');
const primeira = performance.now() - t;
t = performance.now();
for (let r = 0; r < 4; r++) for (const n of nomes) api.icone(n, 'Bebidas');
const repetida = (performance.now() - t) / 4;
check('5.000 nomes novos em menos de 300 ms', primeira < 300, `${primeira.toFixed(1)} ms`);
check('repetição (re-render do Alpine) usa a memória', repetida < 50, `${repetida.toFixed(1)} ms`);

// ─── Mesmo mapa no app e na nuvem ───
check('cópia da nuvem igual à do app', readFileSync(ARQUIVO_NUVEM, 'utf8') === codigo,
  'copie src/public/js/icone-produto.js para cloud/src/public/js/');

// ─── As telas carregam o script ───
const telas = [
  'src/views/partials/theme-init.ejs',
  'cloud/src/views/cardapio.ejs',
  'cloud/src/views/pedido.ejs',
];
for (const tela of telas) {
  check(`${tela} carrega /js/icone-produto.js`, readFileSync(path.join(RAIZ, tela), 'utf8').includes('/js/icone-produto.js'));
}
const usos = [
  'src/modules/store/views/store-pdv.ejs',
  'src/modules/commercial/views/commercial-products.ejs',
  'src/modules/commercial/views/commercial-purchases.ejs',
  'src/modules/comandas/views/comandas-detalhe.ejs',
  'src/modules/foodservice/views/foodservice-routing.ejs',
  'cloud/src/public/js/pedido.js',
];
for (const tela of usos) {
  check(`${tela} usa o ícone do produto`, /iconeProduto|KurukIconeProduto/.test(readFileSync(path.join(RAIZ, tela), 'utf8')));
}

console.log(falhas === 0
  ? `\nÍcones de produto sem foto: TODOS OS TESTES PASSARAM (${total} verificações)`
  : `\n${falhas} de ${total} verificações falharam`);
process.exit(falhas === 0 ? 0 : 1);
