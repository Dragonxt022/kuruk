/**
 * Ícone do produto sem foto.
 *
 * Quando um produto não tem foto, as telas mostram um desenho simples (copo, hambúrguer,
 * batom, martelo…) escolhido pelas palavras do NOME do produto e, se o nome não disser nada,
 * da CATEGORIA. Sem correspondência confiável devolve '' e a tela continua com a imagem
 * "sem foto" de sempre — melhor nenhum ícone do que um ícone errado.
 *
 * Regras do mapa:
 *  - ignora acento, maiúsculas e plural simples (sucos, pastéis, limões, pães, batons);
 *  - compara palavras INTEIRAS ("bolo" não casa com "bolota");
 *  - vale a PRIMEIRA palavra do nome que estiver no mapa, porque em português o produto
 *    vem na frente: "suco de laranja" é copo, "bolsa de maquiagem" é bolsa;
 *  - expressões de várias palavras ("cachorro quente", "escova de dente") ganham da palavra
 *    solta na mesma posição;
 *  - algumas palavras de duplo sentido BLOQUEIAM ("torta de frango", "capa de celular",
 *    "molho de tomate"): o nome não ganha ícone, para não mostrar coisa errada.
 *
 * Os desenhos são traços em `currentColor` no estilo dos ícones do Kuruk (Lucide, licença ISC;
 * alguns redesenhados aqui no mesmo traço), então acompanham a cor do tema e o modo escuro.
 * O SVG sai daqui pronto e NUNCA leva o nome do produto dentro: a tela pode usar x-html sem
 * risco. Mesmo arquivo no app (src/public/js) e na nuvem (cloud/src/public/js) — o teste
 * `test:icones-produto` confere que as duas cópias são iguais.
 */
(function (global) {
  'use strict';

  // ─── Desenhos (viewBox 24×24, traço 2) ───
  var DESENHOS = {
    copo: '<path d="m6 8 1.75 12.28a2 2 0 0 0 2 1.72h4.54a2 2 0 0 0 2-1.72L18 8"/><path d="M5 8h14"/><path d="M7 15a6.47 6.47 0 0 1 5 0 6.47 6.47 0 0 0 5 0"/><path d="m12 8 1-6h2"/>',
    xicara: '<path d="M10 2v2"/><path d="M14 2v2"/><path d="M6 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>',
    cerveja: '<path d="M17 11h1a3 3 0 0 1 0 6h-1"/><path d="M9 12v6"/><path d="M13 12v6"/><path d="M14 7.5c-1 0-1.44.5-3 .5s-2-.5-3-.5-1.72.5-2.5.5a2.5 2.5 0 0 1 0-5c.78 0 1.57.5 2.5.5S9.44 2 11 2s2 1.5 3 1.5 1.72-.5 2.5-.5a2.5 2.5 0 0 1 0 5c-.78 0-1.5-.5-2.5-.5Z"/><path d="M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"/>',
    taca: '<path d="M8 22h8"/><path d="M7 10h10"/><path d="M12 15v7"/><path d="M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z"/>',
    garrafa: '<path d="M10 2h4"/><path d="M10 2v3.5L8.4 8A2 2 0 0 0 8 9.2V20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V9.2a2 2 0 0 0-.4-1.2L14 5.5V2"/><path d="M8 13h8"/>',
    leite: '<path d="M8 2h8"/><path d="M9 2v2.789a4 4 0 0 1-.672 2.219l-.656.984A4 4 0 0 0 7 10.212V20a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-9.789a4 4 0 0 0-.672-2.219l-.656-.984A4 4 0 0 1 15 4.788V2"/><path d="M7 15a6.47 6.47 0 0 1 5 0 6.47 6.47 0 0 0 5 0"/>',
    hamburguer: '<path d="M12 16H4a2 2 0 1 1 0-4h16a2 2 0 1 1 0 4h-4.25"/><path d="M5 12a2 2 0 0 1-2-2 9 7 0 0 1 18 0 2 2 0 0 1-2 2"/><path d="M5 16a2 2 0 0 0-2 2 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 2 2 0 0 0-2-2"/><path d="m6.67 12 6.13 4.6a2 2 0 0 0 2.8-.4l3.15-4.2"/>',
    pizza: '<path d="m12 14-1 1"/><path d="m13.75 18.25-1.25 1.42"/><path d="M17.775 5.654a15.68 15.68 0 0 0-12.121 12.12"/><path d="M18.8 9.3a1 1 0 0 0 2.1 7.7"/><path d="M21.964 20.732a1 1 0 0 1-1.232 1.232l-18-5a1 1 0 0 1-.695-1.232A19.68 19.68 0 0 1 15.732 2.037a1 1 0 0 1 1.232.695z"/>',
    salgado: '<path d="M10.2 18H4.774a1.5 1.5 0 0 1-1.352-.97 11 11 0 0 1 .132-6.487"/><path d="M18 10.2V4.774a1.5 1.5 0 0 0-.97-1.352 11 11 0 0 0-6.486.132"/><path d="M18 5a4 3 0 0 1 4 3 2 2 0 0 1-2 2 10 10 0 0 0-5.139 1.42"/><path d="M5 18a3 4 0 0 0 3 4 2 2 0 0 0 2-2 10 10 0 0 1 1.42-5.14"/><path d="M8.709 2.554a10 10 0 0 0-6.155 6.155 1.5 1.5 0 0 0 .676 1.626l9.807 5.42a2 2 0 0 0 2.718-2.718l-5.42-9.807a1.5 1.5 0 0 0-1.626-.676"/>',
    pao: '<path d="M5 21h14a1 1 0 0 0 1-1v-9.2A4 4 0 0 0 17 3H7a4 4 0 0 0-3 6.8V20a1 1 0 0 0 1 1Z"/><path d="M9 8v3"/><path d="M12 7v4"/><path d="M15 8v3"/>',
    bolo: '<path d="M16 13H3"/><path d="M16 17H3"/><path d="m7.2 7.9-3.388 2.5A2 2 0 0 0 3 12.01V20a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-8.654c0-2-2.44-6.026-6.44-8.026a1 1 0 0 0-1.082.057L10.4 5.6"/><circle cx="9" cy="7" r="2"/>',
    sorvete: '<path d="m7 11 4.08 10.35a1 1 0 0 0 1.84 0L17 11"/><path d="M17 7A5 5 0 0 0 7 7"/><path d="M17 7a2 2 0 0 1 0 4H7a2 2 0 0 1 0-4"/>',
    doce: '<path d="M10 7v10.9"/><path d="M14 6.1V17"/><path d="M16 7V3a1 1 0 0 1 1.707-.707 2.5 2.5 0 0 0 2.152.717 1 1 0 0 1 1.131 1.131 2.5 2.5 0 0 0 .717 2.152A1 1 0 0 1 21 8h-4"/><path d="M16.536 7.465a5 5 0 0 0-7.072 0l-2 2a5 5 0 0 0 0 7.07 5 5 0 0 0 7.072 0l2-2a5 5 0 0 0 0-7.07"/><path d="M8 17v4a1 1 0 0 1-1.707.707 2.5 2.5 0 0 0-2.152-.717 1 1 0 0 1-1.131-1.131 2.5 2.5 0 0 0-.717-2.152A1 1 0 0 1 3 16h4"/>',
    biscoito: '<path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5"/><path d="M8.5 8.5v.01"/><path d="M16 15.5v.01"/><path d="M12 12v.01"/><path d="M11 17v.01"/><path d="M7 14v.01"/>',
    porcao: '<path d="M18 8a2 2 0 0 0 0-4 2 2 0 0 0-4 0 2 2 0 0 0-4 0 2 2 0 0 0-4 0 2 2 0 0 0 0 4"/><path d="M10 22 9 8"/><path d="m14 22 1-14"/><path d="M20 8c.5 0 .9.4.8 1l-2.6 12c-.1.5-.7 1-1.2 1H7c-.6 0-1.1-.4-1.2-1L3.2 9c-.1-.6.3-1 .8-1Z"/>',
    prato: '<path d="M12 21a9 9 0 0 0 9-9H3a9 9 0 0 0 9 9Z"/><path d="M7 21h10"/><path d="M19.5 12 22 6"/><path d="M16.25 3c.27.1.8.53.75 1.36-.06.83-.93 1.2-1 2.02-.05.78.34 1.24.73 1.62"/><path d="M11.25 3c.27.1.8.53.74 1.36-.05.83-.93 1.2-.98 2.02-.06.78.33 1.24.72 1.62"/><path d="M6.25 3c.27.1.8.53.75 1.36-.06.83-.93 1.2-1 2.02-.05.78.34 1.24.74 1.62"/>',
    carne: '<path d="M16.4 13.7A6.5 6.5 0 1 0 6.28 6.6c-1.1 3.13-.78 3.9-3.18 6.08A3 3 0 0 0 5 18c4 0 8.4-1.8 11.4-4.3"/><path d="m18.5 6 2.19 4.5a6.48 6.48 0 0 1-2.29 7.2C15.4 20.2 11 22 7 22a3 3 0 0 1-2.68-1.66L2.4 16.5"/><circle cx="12.5" cy="8.5" r="2.5"/>',
    frango: '<path d="M15.4 15.63a7.875 6 135 1 1 6.23-6.23 4.5 3.43 135 0 0-6.23 6.23"/><path d="m8.29 12.71-2.6 2.6a2.5 2.5 0 1 0-1.65 4.65A2.5 2.5 0 1 0 8.7 18.3l2.59-2.59"/>',
    peixe: '<path d="M6.5 12c.94-3.46 4.94-6 8.5-6 3.56 0 6.06 2.54 7 6-.94 3.47-3.44 6-7 6s-7.56-2.53-8.5-6Z"/><path d="M18 12v.5"/><path d="M16 17.93a9.77 9.77 0 0 1 0-11.86"/><path d="M7 10.67C7 8 5.58 5.97 2.73 5.5c-1 1.5-1 5 .23 6.5-1.24 1.5-1.24 5-.23 6.5C5.58 18.03 7 16 7 13.33"/>',
    ovo: '<path d="M12 2C8 2 4 8 4 14a8 8 0 0 0 16 0c0-6-4-12-8-12"/>',
    fruta: '<path d="M12 6.528V3a1 1 0 0 1 1-1"/><path d="M18.237 21A15 15 0 0 0 22 11a6 6 0 0 0-10-4.472A6 6 0 0 0 2 11a15.1 15.1 0 0 0 3.763 10 3 3 0 0 0 3.648.648 5.5 5.5 0 0 1 5.178 0A3 3 0 0 0 18.237 21"/>',
    legume: '<path d="M2.27 21.7s9.87-3.5 12.73-6.36a4.5 4.5 0 0 0-6.36-6.37C5.77 11.84 2.27 21.7 2.27 21.7zM8.64 14l-2.05-2.04M15.34 15l-2.46-2.46"/><path d="M22 9s-1.33-2-3.5-2C16.86 7 15 9 15 9s1.33 2 3.5 2S22 9 22 9z"/><path d="M15 2s-2 1.33-2 3.5S15 9 15 9s2-1.84 2-3.5C17 3.33 15 2 15 2z"/>',
    graos: '<path d="M2 22 16 8"/><path d="M3.47 12.53 5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M7.47 8.53 9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M11.47 4.53 13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M20 2h2v2a4 4 0 0 1-4 4h-2V6a4 4 0 0 1 4-4Z"/><path d="M11.47 17.47 13 19l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L5 19l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/><path d="M15.47 13.47 17 15l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L9 15l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/><path d="M19.47 9.47 21 11l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L13 11l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/>',
    gelo: '<path d="M2 12h20"/><path d="M12 2v20"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/>',
    remedio: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
    curativo: '<path d="M10 10.01h.01"/><path d="M10 14.01h.01"/><path d="M14 10.01h.01"/><path d="M14 14.01h.01"/><path d="M18 6v11.5"/><path d="M6 6v12"/><rect x="2" y="6" width="20" height="12" rx="2"/>',
    termometro: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
    seringa: '<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3c-1 1-2.5 1-3.4 0l-.6-.6c-1-1-1-2.5 0-3.4L15 5"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/><path d="m14 4 6 6"/>',
    dente: '<path d="M9.3 3.6C7.8 2.9 6.4 3.1 5.3 4 3.7 5.3 3.1 7.4 3.5 9.7c.5 2.7 1.3 4.6 2.1 7.4.5 1.8.8 3.5 1.2 5.4.2 1 .7 1.6 1.5 1.6.9 0 1.4-.7 1.6-1.7.3-1.3.5-2.7 1-4 .3-.9.7-1.4 1.2-1.4s.9.5 1.2 1.4c.5 1.3.7 2.7 1 4 .2 1 .7 1.7 1.6 1.7.8 0 1.3-.6 1.5-1.6.4-1.9.7-3.6 1.2-5.4.8-2.8 1.6-4.7 2.1-7.4.4-2.3-.2-4.4-1.8-5.7-1.1-.9-2.5-1.1-4-.4-1.4.6-2.9.6-4.3 0Z"/>',
    frasco: '<path d="M9 2h5"/><path d="M11 2v4"/><path d="M14 2v2"/><path d="M8 6h6a1 1 0 0 1 1 1v1.5l1.5 2V20a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-9.5l1.5-2V7a1 1 0 0 1 1-1Z"/><path d="M6.5 14h10"/>',
    limpeza: '<path d="M3 3h.01"/><path d="M7 5h.01"/><path d="M11 7h.01"/><path d="M3 7h.01"/><path d="M7 9h.01"/><path d="M3 11h.01"/><rect width="4" height="4" x="15" y="5"/><path d="m19 9 2 2v10c0 .6-.4 1-1 1h-6c-.6 0-1-.4-1-1V11l2-2"/><path d="m13 14 8-2"/><path d="m13 19 8-2"/>',
    batom: '<path d="M8 13h8v8a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1Z"/><path d="M9 13V9h6v4"/><path d="M10 9V5.5L14 2v7"/>',
    esmalte: '<path d="M10 2h4v7h-4Z"/><path d="M7 11a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2Z"/><path d="M7 14h10"/>',
    perfume: '<rect x="5" y="9" width="14" height="13" rx="3"/><path d="M10 9V6h4v3"/><path d="M9 2h6v4H9Z"/><path d="M9 15h6"/>',
    pente: '<path d="M3 6h18v4H3Z"/><path d="M5 10v8"/><path d="M8 10v8"/><path d="M11 10v8"/><path d="M14 10v8"/><path d="M17 10v8"/><path d="M20 10v6"/>',
    joia: '<path d="M6 3h12l4 6-10 13L2 9Z"/><path d="M11 3 8 9l4 13 4-13-3-6"/><path d="M2 9h20"/>',
    anel: '<circle cx="12" cy="15" r="6"/><path d="m9.5 5 2.5-3 2.5 3-2.5 4Z"/>',
    relogio: '<circle cx="12" cy="12" r="6"/><path d="M12 10v2l1 1"/><path d="m16.13 7.66-.81-4.05a2 2 0 0 0-2-1.61h-2.68a2 2 0 0 0-2 1.61l-.78 4.05"/><path d="m7.88 16.36.8 4a2 2 0 0 0 2 1.61h2.72a2 2 0 0 0 2-1.61l.81-4.05"/>',
    oculos: '<circle cx="6" cy="15" r="4"/><circle cx="18" cy="15" r="4"/><path d="M14 15a2 2 0 0 0-2-1 2 2 0 0 0-2 1"/><path d="M2.5 13 5 7c.7-1.3 1.4-2 3-2"/><path d="M21.5 13 19 7c-.7-1.3-1.5-2-3-2"/>',
    bolsa: '<path d="M2.048 18.566A2 2 0 0 0 4 21h16a2 2 0 0 0 1.952-2.434l-2-9A2 2 0 0 0 18 8H6a2 2 0 0 0-1.952 1.566z"/><path d="M8 11V6a4 4 0 0 1 8 0v5"/>',
    mochila: '<path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
    carteira: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    chapeu: '<path d="M3 15a8 7.5 0 0 1 16 0"/><path d="M3 15h17.6a1 1 0 0 1 .8 1.6L20.5 18H4a1 1 0 0 1-1-1Z"/><path d="M11 7.5V6"/><path d="M11 7.5c-1.5 1.8-2.2 4.3-2.3 7.5"/>',
    camiseta: '<path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/>',
    calca: '<path d="M6 2h12l1.5 20h-5.5L12 10l-2 12H4.5Z"/><path d="M6 6h12"/>',
    vestido: '<path d="M9 2v4l-1.5 4L4 22h16l-3.5-12L15 6V2"/><path d="M9 6h6"/><path d="M7.5 10h9"/>',
    calcado: '<path d="M2 8v10h20v-2.5a3 3 0 0 0-2.4-2.94L15 11.5 11.5 8Z"/><path d="M2 14.5h20"/><path d="m8.5 8 1.5 2.5"/><path d="m11.5 9.5 1.5 2"/>',
    caderno: '<path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M16 2v20"/>',
    livro: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>',
    lapis: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    regua: '<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/>',
    tesoura: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
    pasta: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    martelo: '<path d="m15 12-8.373 8.373a1 1 0 1 1-3-3L12 9"/><path d="m18 15 4-4"/><path d="m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172V7l-2.26-2.26a6 6 0 0 0-4.202-1.756L9 2.96l.92.82A6.18 6.18 0 0 1 12 8.4V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5"/>',
    ferramenta: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    cadeado: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    chave: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
    celular: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
    fone: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
    tomada: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    mouse: '<rect x="5" y="2" width="14" height="20" rx="7"/><path d="M12 6v4"/>',
    teclado: '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
    notebook: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
    tela: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    som: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M12 6h.01"/><circle cx="12" cy="14" r="4"/><path d="M12 14h.01"/>',
    controle: '<path d="M6 12h4"/><path d="M8 10v4"/><path d="M15 13h.01"/><path d="M18 11h.01"/><rect width="20" height="12" x="2" y="6" rx="2"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    lampada: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    pilha: '<rect width="16" height="10" x="2" y="7" rx="2"/><path d="M22 11v2"/><path d="M6 11v2"/><path d="M10 11v2"/>',
    pet: '<circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>',
    brinquedo: '<path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>',
    bola: '<circle cx="12" cy="12" r="10"/><path d="m12 7.5 4 2.9-1.5 4.6h-5L8 10.4Z"/><path d="M12 2v5.5"/><path d="m16 10.4 5.5-1.8"/><path d="m14.5 15 3.4 4.7"/><path d="m9.5 15-3.4 4.7"/><path d="M8 10.4 2.5 8.6"/>',
    balde: '<path d="M4 8h16l-1.8 12.2A2 2 0 0 1 16.2 22H7.8a2 2 0 0 1-2-1.8Z"/><path d="M4 8a8 6 0 0 1 16 0"/>',
    bacia: '<path d="M2 9h20"/><path d="m4 9 1.6 9.6A2 2 0 0 0 7.6 20h8.8a2 2 0 0 0 2-1.4L20 9"/><path d="M6.5 13.5h11"/>',
    panela: '<path d="M2 12h20"/><path d="M20 12v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8"/><path d="m4 8 16-4"/><path d="m8.86 6.78-.45-1.81a2 2 0 0 1 1.45-2.43l1.94-.48a2 2 0 0 1 2.43 1.46l.45 1.8"/>',
    talher: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
    vassoura: '<path d="m13 11 9-9"/><path d="M14.6 12.6c.8.8.9 2.1.2 3L10 21l-7-7 5.4-4.8c.9-.7 2.2-.6 3 .2Z"/><path d="m6.8 10.4 6.8 6.8"/><path d="m5 17 1.4-1.4"/>',
    flor: '<circle cx="12" cy="12" r="3"/><path d="M12 16.5A4.5 4.5 0 1 1 7.5 12 4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 1 1 4.5 4.5 4.5 4.5 0 1 1-4.5 4.5"/><path d="M12 7.5V9"/><path d="M7.5 12H9"/><path d="M16.5 12H15"/><path d="M12 16.5V15"/>',
    planta: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
    fogo: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  };

  // ─── Palavras → desenho. Chave já sem acento, minúscula e no singular. ───
  // `null` = palavra de duplo sentido: se for ela a primeira do nome, nenhum ícone.
  var PALAVRAS = {
    // bebidas
    copo: ['suco', 'refrigerante', 'refri', 'milkshake', 'shake', 'vitamina', 'batida', 'soda', 'refresco',
      'acai', 'smoothie', 'frappe', 'limonada', 'laranjada', 'guarana', 'coca', 'pepsi', 'fanta', 'sprite',
      'copo', 'bebida', 'drink', 'energetico', 'isotonico', 'cha gelado', 'coca cola', 'mate gelado',
      'caldo de cana'],
    xicara: ['cafe', 'cappuccino', 'capuccino', 'expresso', 'espresso', 'cha', 'caneca', 'xicara', 'achocolatado',
      'chocolate quente', 'cafeteria', 'latte', 'mocaccino'],
    cerveja: ['cerveja', 'chopp', 'chope', 'long neck', 'skol', 'brahma', 'heineken', 'budweiser', 'antarctica',
      'itaipava', 'amstel', 'stella artois'],
    taca: ['vinho', 'espumante', 'champanhe', 'champagne', 'taca', 'caipirinha', 'caipiroska', 'drinque', 'licor',
      'whisky', 'whiskey', 'vodka', 'cachaca', 'gin', 'tequila', 'rum'],
    garrafa: ['agua', 'garrafa', 'garrafinha', 'agua de coco', 'agua mineral', 'agua com gas'],
    leite: ['leite', 'iogurte', 'requeijao', 'manteiga', 'laticinio', 'creme de leite', 'leite condensado', 'coalhada'],
    // comida
    hamburguer: ['lanche', 'hamburguer', 'hamburger', 'burger', 'cheeseburger', 'cheeseburguer', 'sanduiche',
      'misto', 'misto quente', 'bauru', 'beirute', 'cachorro quente', 'hot dog', 'hotdog', 'xburguer', 'xsalada',
      'xtudo', 'xbacon', 'xegg', 'x burguer', 'x burger', 'x salada', 'x tudo', 'x bacon', 'x egg', 'x frango',
      'x calabresa', 'x picanha', 'wrap', 'lanchonete'],
    pizza: ['pizza', 'calzone', 'pizzaria'],
    salgado: ['salgado', 'coxinha', 'pastel', 'esfiha', 'esfirra', 'empada', 'empadinha', 'kibe', 'quibe', 'croissant',
      'enroladinho', 'risole', 'bolinha de queijo', 'empanada', 'salgadinho', 'folhado', 'joelho', 'tapioca'],
    pao: ['pao', 'paes', 'baguete', 'torrada', 'bisnaga', 'broa', 'rosca', 'padaria', 'pao de queijo', 'pao frances',
      'pao de forma'],
    bolo: ['bolo', 'cupcake', 'sobremesa', 'pudim', 'mousse', 'cheesecake', 'brownie', 'confeitaria', 'pave',
      'fatia de bolo', 'rocambole', 'sonho', 'donut', 'rosquinha'],
    sorvete: ['sorvete', 'picole', 'casquinha', 'gelato', 'sundae', 'sorveteria', 'geladinho', 'sacole'],
    doce: ['doce', 'bala', 'pirulito', 'chiclete', 'brigadeiro', 'bombom', 'chocolate', 'beijinho', 'trufa', 'pacoca',
      'docinho', 'jujuba', 'marshmallow', 'goma', 'cocada', 'pe de moleque', 'doce de leite', 'confeito'],
    biscoito: ['biscoito', 'bolacha', 'cookie', 'wafer', 'cracker', 'rosquinha de coco'],
    porcao: ['porcao', 'pipoca', 'fritas', 'batata frita', 'batata palha', 'nugget', 'onion rings', 'petisco de bar',
      'aperitivo', 'mandioca frita', 'polenta frita'],
    prato: ['prato feito', 'marmita', 'marmitex', 'refeicao', 'almoco', 'jantar', 'executivo', 'pf', 'sopa', 'caldo',
      'macarrao', 'macarronada', 'lasanha', 'espaguete', 'nhoque', 'risoto', 'feijoada', 'salada', 'yakisoba',
      'estrogonofe', 'strogonoff', 'escondidinho', 'parmegiana', 'self service', 'buffet', 'arroz e feijao',
      'prato do dia'],
    carne: ['carne', 'bife', 'picanha', 'costela', 'alcatra', 'maminha', 'fraldinha', 'contrafile', 'linguica',
      'calabresa', 'churrasco', 'espetinho', 'espeto', 'cupim', 'acem', 'patinho', 'musculo', 'carne moida',
      'hamburguer de carne', 'bacon', 'presunto', 'salsicha', 'mortadela', 'salame', 'acougue', 'frios'],
    frango: ['frango', 'galinha', 'coxa', 'sobrecoxa', 'asa', 'asinha', 'galeto', 'peito de frango', 'chester',
      'peru', 'file de frango'],
    peixe: ['peixe', 'salmao', 'tilapia', 'atum', 'sardinha', 'bacalhau', 'camarao', 'sushi', 'sashimi', 'temaki',
      'uramaki', 'hossomaki', 'niguiri', 'frutos do mar', 'pescado', 'merluza', 'pescada'],
    ovo: ['ovo', 'omelete', 'ovo de codorna'],
    fruta: ['fruta', 'maca', 'banana', 'laranja', 'uva', 'morango', 'abacaxi', 'melancia', 'melao', 'mamao', 'limao',
      'pera', 'kiwi', 'goiaba', 'maracuja', 'tangerina', 'mexerica', 'ponkan', 'abacate', 'pessego', 'ameixa',
      'caqui', 'acerola', 'coco', 'cereja', 'framboesa', 'mirtilo', 'salada de fruta', 'hortifruti'],
    legume: ['legume', 'verdura', 'hortalica', 'alface', 'tomate', 'cenoura', 'cebola', 'alho', 'batata', 'pepino',
      'pimentao', 'abobrinha', 'abobora', 'beterraba', 'brocolis', 'couve', 'repolho', 'chuchu', 'mandioca',
      'aipim', 'macaxeira', 'inhame', 'berinjela', 'rucula', 'agriao', 'espinafre', 'quiabo', 'milho verde',
      'cheiro verde', 'salsinha', 'cebolinha', 'coentro'],
    graos: ['arroz', 'feijao', 'farinha', 'trigo', 'aveia', 'granola', 'milho', 'cereal', 'fuba', 'lentilha',
      'grao de bico', 'ervilha', 'quinoa', 'linhaca', 'chia', 'mercearia', 'cesta basica'],
    gelo: ['gelo', 'saco de gelo'],
    // farmácia e higiene
    remedio: ['remedio', 'medicamento', 'comprimido', 'capsula', 'dipirona', 'paracetamol', 'ibuprofeno', 'dorflex',
      'neosaldina', 'omeprazol', 'amoxicilina', 'losartana', 'antibiotico', 'analgesico', 'antialergico',
      'polivitaminico', 'suplemento', 'farmacia', 'drogaria', 'generico', 'tylenol', 'buscopan'],
    curativo: ['curativo', 'band aid', 'esparadrapo', 'gaze', 'atadura', 'micropore'],
    termometro: ['termometro'],
    seringa: ['seringa'],
    dente: ['escova de dente', 'escova dental', 'creme dental', 'pasta de dente', 'pasta dental', 'fio dental',
      'enxaguante bucal', 'colgate', 'oral b'],
    frasco: ['sabonete', 'shampoo', 'xampu', 'condicionador', 'hidratante', 'desodorante', 'locao', 'protetor solar',
      'filtro solar', 'gel', 'alcool em gel', 'creme hidratante', 'creme para pentear', 'oleo corporal',
      'higiene', 'cosmetico', 'antisseptico', 'xarope', 'colirio', 'soro fisiologico'],
    limpeza: ['detergente', 'sabao', 'sabao em po', 'amaciante', 'desinfetante', 'agua sanitaria', 'alvejante',
      'multiuso', 'limpador', 'limpeza', 'lustra movel', 'tira manchas', 'inseticida', 'repelente', 'cloro',
      'ype', 'omo', 'pinho sol', 'limpa vidro'],
    // beleza
    batom: ['batom', 'maquiagem', 'gloss', 'lip tint', 'base liquida', 'po compacto', 'blush', 'sombra',
      'rimel', 'mascara de cilios', 'delineador', 'corretivo', 'iluminador', 'bronzer', 'primer', 'lapis de olho',
      'paleta de sombra'],
    esmalte: ['esmalte', 'removedor de esmalte', 'acetona', 'manicure', 'unha postica'],
    perfume: ['perfume', 'colonia', 'deo colonia', 'body splash', 'fragrancia', 'perfumaria', 'eau de parfum',
      'eau de toilette'],
    pente: ['pente', 'escova de cabelo', 'chapinha', 'secador', 'presilha', 'piranha de cabelo', 'tiara',
      'elastico de cabelo', 'xuxinha', 'touca'],
    // acessórios
    joia: ['joia', 'bijuteria', 'brinco', 'colar', 'pulseira', 'pingente', 'corrente', 'gargantilha', 'tornozeleira',
      'piercing', 'semijoia', 'berloque', 'broche'],
    anel: ['anel', 'alianca', 'solitario'],
    relogio: ['relogio', 'smartwatch'],
    oculos: ['oculos', 'oculos de sol', 'armacao'],
    bolsa: ['bolsa', 'sacola', 'necessaire', 'pochete', 'mala', 'clutch', 'bolsa termica', 'ecobag', 'frasqueira'],
    mochila: ['mochila', 'lancheira', 'estojo'],
    carteira: ['carteira', 'porta cartao', 'porta moeda'],
    chapeu: ['chapeu', 'bone', 'viseira', 'gorro', 'boina'],
    // roupa e calçado
    camiseta: ['camiseta', 'camisa', 'blusa', 'regata', 'polo', 'moletom', 'jaqueta', 'casaco', 'blusao', 'cropped',
      'body', 'baby look', 'roupa', 'vestuario', 'pijama', 'uniforme', 'agasalho', 'colete', 'cardigan',
      'camisola', 'kimono'],
    calca: ['calca', 'bermuda', 'short', 'shorts', 'jeans', 'legging', 'saia', 'macaquinho', 'jardineira'],
    vestido: ['vestido', 'saida de praia', 'biquini', 'maio', 'lingerie', 'sutia', 'calcinha', 'cueca'],
    calcado: ['tenis', 'sapato', 'sandalia', 'chinelo', 'bota', 'sapatilha', 'rasteira', 'tamanco', 'mocassim',
      'scarpin', 'calcado', 'chuteira', 'havaianas', 'crocs', 'pantufa'],
    // papelaria
    caderno: ['caderno', 'agenda', 'bloco de notas', 'fichario', 'planner', 'caderneta', 'papelaria',
      'papel sulfite', 'sulfite', 'resma', 'cartolina', 'papel a4'],
    livro: ['livro', 'apostila', 'revista', 'gibi', 'dicionario', 'biblia', 'album de figurinha'],
    lapis: ['lapis', 'caneta', 'lapiseira', 'marcador', 'marca texto', 'canetinha', 'giz', 'giz de cera', 'pincel atomico',
      'borracha', 'apontador', 'corretivo liquido', 'grafite'],
    regua: ['regua', 'esquadro', 'transferidor', 'compasso', 'trena'],
    tesoura: ['tesoura', 'estilete'],
    pasta: ['pasta escolar', 'pasta arquivo', 'pasta catalogo', 'pasta sanfonada', 'envelope', 'classificador'],
    // ferramentas
    martelo: ['martelo', 'marreta'],
    ferramenta: ['ferramenta', 'chave de fenda', 'chave philips', 'chave inglesa', 'chave allen', 'alicate',
      'furadeira', 'parafusadeira', 'parafuso', 'prego', 'bucha', 'serrote', 'serra', 'esmerilhadeira',
      'lixadeira', 'broca', 'porca', 'arruela', 'ferragem', 'material de construcao', 'torquesa'],
    cadeado: ['cadeado', 'fechadura', 'trinco', 'tranca'],
    chave: ['chave', 'chaveiro', 'copia de chave'],
    // eletrônicos
    celular: ['celular', 'smartphone', 'iphone', 'galaxy', 'motorola', 'xiaomi', 'redmi', 'telefone', 'tablet', 'ipad'],
    fone: ['fone', 'fone de ouvido', 'headset', 'headphone', 'earphone', 'airpods', 'fone bluetooth'],
    tomada: ['carregador', 'cabo usb', 'cabo hdmi', 'cabo de rede', 'cabo carregador', 'cabo tipo c', 'cabo lightning',
      'adaptador', 'benjamim', 'extensao', 'filtro de linha', 'tomada', 'plug', 'fonte de alimentacao',
      'pen drive', 'pendrive', 'cartao de memoria', 'hd externo', 'ssd'],
    mouse: ['mouse', 'mouse pad', 'mousepad'],
    teclado: ['teclado'],
    notebook: ['notebook', 'laptop', 'computador', 'pc', 'informatica', 'eletronico', 'chromebook', 'macbook'],
    tela: ['tv', 'televisao', 'televisor', 'monitor', 'smart tv', 'projetor'],
    som: ['caixa de som', 'caixinha de som', 'som', 'alto falante', 'speaker', 'jbl', 'radio', 'soundbar'],
    controle: ['controle', 'videogame', 'video game', 'console', 'playstation', 'ps4', 'ps5', 'xbox', 'nintendo',
      'joystick', 'gamepad', 'controle remoto'],
    camera: ['camera', 'webcam', 'camera de seguranca', 'filmadora'],
    lampada: ['lampada', 'luminaria', 'abajur', 'led', 'fita led', 'refletor', 'lanterna'],
    pilha: ['pilha', 'bateria', 'power bank', 'powerbank'],
    // pet
    pet: ['pet', 'racao', 'coleira', 'comedouro', 'bebedouro', 'areia sanitaria', 'areia higienica', 'areia de gato',
      'petshop', 'pet shop', 'arranhador', 'caminha pet', 'tapete higienico', 'antipulga', 'vermifugo',
      'sache para gato', 'sache para cachorro', 'biscoito para cachorro', 'osso para cachorro'],
    // brinquedos
    brinquedo: ['brinquedo', 'boneca', 'boneco', 'pelucia', 'quebra cabeca', 'lego', 'jogo de tabuleiro',
      'carrinho de brinquedo', 'massinha', 'slime', 'piao', 'ioio', 'blocos de montar', 'brinquedoteca',
      'action figure', 'cubo magico'],
    bola: ['bola', 'bola de futebol', 'bola de volei', 'bola de basquete', 'bola de praia'],
    // utilidades domésticas
    balde: ['balde', 'lixeira', 'cesto de lixo'],
    bacia: ['bacia', 'tigela', 'travessa', 'saladeira', 'tupperware', 'marmiteira', 'pote plastico'],
    panela: ['panela', 'frigideira', 'cacarola', 'caldeirao', 'panela de pressao', 'chaleira', 'leiteira', 'wok',
      'assadeira', 'utilidade domestica', 'utensilio'],
    talher: ['talher', 'garfo', 'faca', 'colher', 'concha', 'escumadeira', 'espatula', 'prato', 'pratos',
      'aparelho de jantar', 'jogo de talher'],
    vassoura: ['vassoura', 'rodo', 'pa de lixo', 'esfregao', 'mop', 'espanador'],
    // casa e jardim
    flor: ['flor', 'buque', 'rosa', 'orquidea', 'girassol', 'arranjo floral', 'floricultura', 'coroa de flores'],
    planta: ['planta', 'muda', 'suculenta', 'cacto', 'samambaia', 'adubo', 'terra vegetal', 'semente', 'jardim',
      'jardinagem'],
    fogo: ['gas', 'botijao', 'botijao de gas', 'carvao', 'fosforo', 'isqueiro', 'acendedor'],
  };

  // Primeira palavra de duplo sentido: o nome fica sem ícone (melhor a imagem "sem foto").
  // Expressões começando por elas ainda valem ("caixa de som", "pasta de dente"), porque a
  // expressão mais longa é testada antes.
  var BLOQUEIOS = ['torta', 'molho', 'forma', 'capa', 'capinha', 'pelicula', 'suporte', 'porta', 'tampa', 'caixa',
    'saco', 'pasta', 'cabo', 'manga', 'tinta', 'jogo', 'essencia', 'aroma', 'adesivo', 'estampa', 'enfeite',
    'miniatura', 'refil', 'massa', 'cobertura', 'recheio', 'base', 'pincel', 'esponja', 'fantasia', 'sabor',
    'tempero', 'po', 'cola', 'meia', 'agulha', 'grampo', 'arquivo', 'prancha', 'bloco'];

  // ─── Normalização ───
  var ACENTOS = /[\u0300-\u036f]/g;
  function palavras(texto) {
    return String(texto == null ? '' : texto)
      .toLowerCase()
      .normalize('NFD')
      .replace(ACENTOS, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean);
  }

  var VOCABULARIO = Object.create(null); // toda palavra que aparece em alguma chave
  var SIMPLES = Object.create(null);     // palavra → desenho (ou null = bloqueio)
  var EXPRESSOES = Object.create(null);  // 1ª palavra → [{ partes, desenho }], mais longas antes

  function registrar(chave, desenho) {
    var partes = palavras(chave);
    if (!partes.length) return;
    for (var i = 0; i < partes.length; i++) VOCABULARIO[partes[i]] = true;
    if (partes.length === 1) {
      // A primeira entrada vence: um bloqueio não apaga uma palavra mapeada, nem o contrário.
      if (!(partes[0] in SIMPLES)) SIMPLES[partes[0]] = desenho;
      return;
    }
    (EXPRESSOES[partes[0]] = EXPRESSOES[partes[0]] || []).push({ partes: partes, desenho: desenho });
  }
  Object.keys(PALAVRAS).forEach(function (desenho) {
    PALAVRAS[desenho].forEach(function (chave) { registrar(chave, desenho); });
  });
  BLOQUEIOS.forEach(function (chave) { registrar(chave, null); });

  function chaveDireta(p) { return p in SIMPLES || p in EXPRESSOES; }

  /**
   * Forma da palavra que o mapa conhece: tira o plural simples só quando a forma singular
   * existe no mapa ("flores" → "flor", "bolotas" continua "bolotas").
   */
  function canonica(p) {
    if (p.length < 3 || chaveDireta(p)) return p;
    var tentativas = [];
    var fim = p.slice(-3);
    if (fim === 'oes' || fim === 'aes') tentativas.push(p.slice(0, -3) + 'ao');
    if (fim === 'eis') tentativas.push(p.slice(0, -3) + 'el');
    if (fim === 'ais') tentativas.push(p.slice(0, -3) + 'al');
    if (p.slice(-2) === 'ns') tentativas.push(p.slice(0, -2) + 'm');
    if (p.slice(-2) === 'es') tentativas.push(p.slice(0, -2));
    if (p.slice(-1) === 's') tentativas.push(p.slice(0, -1));
    var i;
    for (i = 0; i < tentativas.length; i++) if (chaveDireta(tentativas[i])) return tentativas[i];
    if (VOCABULARIO[p]) return p;
    for (i = 0; i < tentativas.length; i++) if (VOCABULARIO[tentativas[i]]) return tentativas[i];
    return p;
  }

  // As palavras de dentro das expressões passam pela mesma forma canônica do texto procurado
  // ("coroa de flores" casa com "coroas de flor"). A primeira fica como está: é a chave.
  Object.keys(EXPRESSOES).forEach(function (k) {
    EXPRESSOES[k].forEach(function (e) {
      e.partes = [e.partes[0]].concat(e.partes.slice(1).map(canonica));
    });
    EXPRESSOES[k].sort(function (a, b) { return b.partes.length - a.partes.length; });
  });

  /**
   * Nome do desenho para um texto, `null` se o texto não diz nada, ou `false` se a primeira
   * palavra reconhecida é de duplo sentido (bloqueio).
   */
  function procurar(texto) {
    var p = palavras(texto).map(canonica);
    for (var i = 0; i < p.length; i++) {
      var lista = EXPRESSOES[p[i]];
      if (lista) {
        for (var j = 0; j < lista.length; j++) {
          var partes = lista[j].partes;
          var ok = i + partes.length <= p.length;
          for (var k = 1; ok && k < partes.length; k++) ok = p[i + k] === partes[k];
          if (ok) return lista[j].desenho === null ? false : lista[j].desenho;
        }
      }
      if (p[i] in SIMPLES) return SIMPLES[p[i]] === null ? false : SIMPLES[p[i]];
    }
    return null;
  }

  var memoria = new Map();

  /** Nome do desenho do produto (ex.: 'copo') ou `null` quando não há correspondência confiável. */
  function chave(nome, categoria) {
    var id = String(nome == null ? '' : nome) + '\u0000' + String(categoria == null ? '' : categoria);
    if (memoria.has(id)) return memoria.get(id);
    var achado = procurar(nome);
    // A categoria só ajuda quando o nome não diz nada; nome bloqueado continua sem ícone.
    if (achado === null) achado = procurar(categoria);
    var resultado = achado || null;
    if (memoria.size > 5000) memoria.clear();
    memoria.set(id, resultado);
    return resultado;
  }

  /** SVG pronto (decorativo, sem o nome dentro) ou '' quando não há correspondência. */
  function icone(nome, categoria) {
    var k = chave(nome, categoria);
    if (!k) return '';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"' +
      ' stroke-linejoin="round" aria-hidden="true" focusable="false" data-icone="' + k + '">' + DESENHOS[k] + '</svg>';
  }

  global.KurukIconeProduto = { chave: chave, icone: icone, desenhos: Object.keys(DESENHOS) };
  // Atalho para as telas em Alpine: x-html="iconeProduto(p.name, p.category)".
  global.iconeProduto = icone;
})(typeof window !== 'undefined' ? window : globalThis);
