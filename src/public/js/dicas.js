/**
 * Dicas contextuais: uma lâmpada no cabeçalho e um cartão pequeno, um por vez.
 *
 * Regra de ouro: não atrapalhar quem está trabalhando.
 *  - nunca chama focus() nem escuta o teclado (o leitor de código de barras é um teclado);
 *  - o clique no cartão não tira o foco do campo em uso (preventDefault no mousedown);
 *  - sem véu: o resto da tela continua clicável;
 *  - sozinho, só abre uma vez por tela por dia, nunca no PDV/cozinha, no celular,
 *    com janela aberta ou durante o tutorial.
 *
 * Quem decide o que mostrar é o servidor (core/tips/service.ts).
 */
(function () {
  'use strict';

  var ESPERA = 2500;
  var SOME_EM = 12000; // a faixinha que abre sozinha não fica na tela
  var INTERVALO = 3 * 60 * 1000; // entre duas aberturas sozinhas, em qualquer tela
  var LAMPADA =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true">' +
    '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>';

  var dados = null;
  var botao = null;
  var cartao = null;
  var indice = 0;
  var relogio = null;

  function el(tag, classe, texto) {
    var n = document.createElement(tag);
    if (classe) n.className = classe;
    if (texto) n.textContent = texto;
    return n;
  }

  function acao(texto, classe, fn) {
    var b = el('button', classe, texto);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function enviar(url, corpo) {
    return fetch('/api/tips' + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo || {}),
    }).catch(function () {});
  }

  function carregar() {
    return fetch('/api/tips?path=' + encodeURIComponent(location.pathname))
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function marcarVista(dica) {
    if (dica.vista) return;
    dica.vista = true;
    enviar('/' + encodeURIComponent(dica.id) + '/seen');
  }

  function ponto() {
    var marca = botao.querySelector('.dica-ponto');
    var novidade = dados.ligadas && !!dados.auto;
    if (novidade && !marca) botao.appendChild(el('span', 'dica-ponto'));
    if (!novidade && marca) marca.remove();
  }

  function fechar() {
    clearTimeout(relogio);
    if (cartao) cartao.remove();
    cartao = null;
    botao.setAttribute('aria-expanded', 'false');
  }

  /** Cartão vazio com o fechar no canto; quem chama põe o conteúdo. */
  function montar(modo) {
    fechar();
    cartao = el('aside', 'dica-cartao ' + modo);
    cartao.setAttribute('role', 'complementary');
    cartao.setAttribute('aria-label', 'Dica de uso');
    // Sem isto o clique levaria o foco embora do campo de busca do caixa.
    cartao.addEventListener('mousedown', function (e) { e.preventDefault(); });
    var x = acao('×', 'dica-fechar', fechar);
    x.setAttribute('aria-label', 'Fechar dica');
    x.title = 'Fechar';
    cartao.appendChild(x);
    document.body.appendChild(cartao);
    botao.setAttribute('aria-expanded', 'true');
  }

  /** O que abre sozinho: uma linha só. Quem quiser ler, clica; senão ela some. */
  function espiar() {
    var dica = dados.dicas[indice];
    montar('automatica faixa');
    cartao.dataset.dica = dica.id;
    var abrir = acao('', 'dica-espiar', function () { mostrar('automatica'); });
    abrir.innerHTML = LAMPADA;
    abrir.appendChild(el('span', '', dica.titulo));
    cartao.insertBefore(abrir, cartao.firstChild);
    var sumir = function () { relogio = setTimeout(fechar, SOME_EM); };
    cartao.addEventListener('mouseenter', function () { clearTimeout(relogio); });
    cartao.addEventListener('mouseleave', sumir);
    sumir();
    marcarVista(dica);
  }

  function mostrar(modo) {
    if (!dados.ligadas) return mostrarDesligadas(modo);
    var lista = dados.dicas;
    var dica = lista[indice];
    montar(modo);
    cartao.dataset.dica = dica.id;
    cartao.append(el('h2', 'dica-titulo', dica.titulo), el('p', 'dica-texto', dica.texto));
    if (dica.link) {
      var a = el('a', 'dica-link', dica.link.rotulo + ' →');
      a.href = dica.link.href;
      cartao.appendChild(a);
    }

    var rodape = el('div', 'dica-rodape');
    if (!dica.ocultada) {
      rodape.appendChild(acao('Não mostrar de novo', '', function () {
        dica.ocultada = true;
        dados.auto = null;
        enviar('/' + encodeURIComponent(dica.id) + '/dismiss');
        fechar();
        ponto();
      }));
    }
    rodape.appendChild(acao('Desligar dicas', '', function () {
      dados.ligadas = false;
      enviar('/enabled', { enabled: false });
      mostrarDesligadas(modo, 'Pronto, não vou mais abrir dicas sozinho.');
      ponto();
    }));
    if (lista.length > 1) {
      rodape.appendChild(acao((indice + 1) + '/' + lista.length + ' ›', 'dica-proxima', function () {
        indice = (indice + 1) % lista.length;
        mostrar(modo);
      }));
      rodape.lastChild.title = 'Próxima dica';
    }
    cartao.appendChild(rodape);

    marcarVista(dica);
    ponto();
  }

  function mostrarDesligadas(modo, aviso) {
    montar(modo);
    cartao.append(
      el('h2', 'dica-titulo', 'Dicas desligadas'),
      el('p', 'dica-texto', (aviso ? aviso + ' ' : '') + 'Quando quiser, é só ligar de novo pela lâmpada lá em cima.'),
    );
    var botoes = el('div', 'dica-acoes');
    botoes.append(
      acao('Ligar dicas', 'dica-botao principal', function () {
        dados.ligadas = true;
        enviar('/enabled', { enabled: true });
        indice = 0;
        mostrar(modo);
      }),
      acao('Ver todas de novo', 'dica-botao', function () {
        dados.ligadas = true;
        dados.dicas.forEach(function (d) { d.ocultada = false; d.vista = false; });
        Promise.all([enviar('/enabled', { enabled: true }), enviar('/reset')]).then(function () {
          indice = 0;
          mostrar(modo);
        });
      }),
    );
    cartao.appendChild(botoes);
  }

  function ocupado() {
    return (
      document.hidden ||
      !!document.querySelector('dialog[open], .support-panel:not([style*="display: none"]):not([x-cloak])') ||
      !!(window.KurukTour && window.KurukTour.isActive())
    );
  }

  function abrirSozinha() {
    if (!dados.auto || !dados.ligadas || dados.discreta || cartao || ocupado()) return;
    if (window.matchMedia && window.matchMedia('(max-width: 820px)').matches) return;
    var chave = 'kuruk-dica-ultima-' + dados.usuario;
    try {
      if (Date.now() - Number(localStorage.getItem(chave) || 0) < INTERVALO) return;
      localStorage.setItem(chave, String(Date.now()));
    } catch (e) { /* sem localStorage: vale só o limite diário do servidor */ }
    indice = Math.max(0, dados.dicas.findIndex(function (d) { return d.id === dados.auto; }));
    espiar();
    dados.auto = null;
    ponto();
  }

  function iniciar() {
    var barra = document.querySelector('.nav-end');
    if (!barra) return;
    carregar().then(function (resposta) {
      if (!resposta || !resposta.dicas || !resposta.dicas.length) return;
      dados = resposta;
      botao = el('button', 'btn-icon dica-lampada');
      botao.type = 'button';
      botao.title = 'Dicas desta tela';
      botao.setAttribute('aria-label', 'Dicas desta tela');
      botao.setAttribute('aria-expanded', 'false');
      botao.innerHTML = LAMPADA;
      botao.addEventListener('mousedown', function (e) { e.preventDefault(); });
      botao.addEventListener('click', function () {
        if (cartao) return fechar();
        var alvo = dados.dicas.findIndex(function (d) { return d.id === dados.auto; });
        if (alvo < 0) alvo = dados.dicas.findIndex(function (d) { return !d.ocultada; });
        indice = Math.max(0, alvo);
        mostrar('pedida');
        dados.auto = null;
        ponto();
      });
      barra.insertBefore(botao, barra.querySelector('.dropdown'));
      ponto();
      setTimeout(abrirSozinha, ESPERA);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
