/*
  Tela "Sem conexão com o caixa" para quem abre o Kuruk por http:// na rede da loja.

  Em HTTPS/localhost o service worker (sw.js) já mostra a tela guardada. Em http:// o
  navegador não registra o worker, e sair da página com o caixa desligado caía na tela de
  erro do navegador. Aqui a página, ao perceber que o caixa parou de responder, segura a
  próxima navegação, confirma a queda e mostra a mesma tela (bloco .erro-tela de
  views/erro.ejs, baixado enquanto ainda havia conexão) por cima — sem perder o que estava
  aberto.

  Limite: recarregar ou abrir uma aba nova com o caixa fora continua na tela do navegador.
*/
(function () {
  if (window.isSecureContext || !window.navigation || !window.DOMParser) return;

  var buscar = window.fetch.bind(window);
  var modelo = null;
  var suspeita = false;
  var liberada = false;
  var overlay = null;

  window.addEventListener('load', function () {
    buscar('/offline.html').then(function (r) { return r.ok ? r.text() : ''; }).then(function (html) {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var tela = doc.querySelector('.erro-tela');
      var estilo = doc.querySelector('style');
      if (tela && estilo) modelo = { tela: tela, estilo: estilo.textContent.replace('body { margin: 0; }', '') };
    }).catch(function () { /* sem modelo, vale o comportamento do navegador */ });
  });

  // As telas já consultam o caixa de tempos em tempos; a falha delas é o sinal.
  window.fetch = function () {
    return buscar.apply(null, arguments).then(function (r) { suspeita = false; return r; }, function (e) {
      if (e && e.name === 'TypeError') suspeita = true;
      throw e;
    });
  };
  window.addEventListener('offline', function () { suspeita = true; });

  function caixaResponde() {
    var ctrl = new AbortController();
    var prazo = setTimeout(function () { ctrl.abort(); }, 3000);
    return buscar('/api/health', { cache: 'no-store', signal: ctrl.signal })
      .then(function (r) { return r.ok; }, function () { return false; })
      .then(function (ok) { clearTimeout(prazo); return ok; });
  }

  function ir(url, substituir) {
    suspeita = false;
    liberada = true;
    if (substituir) location.replace(url); else location.href = url;
  }

  function mostrar(url, substituir) {
    if (overlay) overlay.remove();
    // <dialog> modal: é o único jeito de ficar acima de outro modal já aberto na tela.
    overlay = document.createElement('dialog');
    overlay.setAttribute('data-sem-x', '');
    overlay.style.cssText = ['position:fixed', 'inset:0', 'width:100%', 'height:100%', 'max-width:none', 'max-height:none',
      'margin:0', 'padding:0', 'border:0', 'border-radius:0', 'transform:none', 'animation:none'].join(' !important;') + ' !important';
    var estilo = document.createElement('style');
    estilo.textContent = modelo.estilo;
    var tela = document.importNode(modelo.tela, true);
    overlay.append(estilo, tela);
    document.body.appendChild(overlay);
    overlay.showModal();
    var atual = overlay;
    var estado = tela.querySelector('.erro-estado');
    tela.querySelector('[data-acao="voltar"]').hidden = false;
    tela.querySelector('[data-acao="tentar"]').focus();

    function tentar() {
      return caixaResponde().then(function (ok) {
        if (overlay !== atual) return;
        if (ok) ir(url, substituir);
        else estado.textContent = 'Ainda sem resposta. Tentando reconectar sozinho…';
      });
    }
    tela.addEventListener('click', function (ev) {
      var acao = ev.target.getAttribute('data-acao');
      if (acao === 'tentar') { estado.textContent = 'Tentando…'; tentar(); }
      if (acao === 'voltar') atual.close();
    });
    atual.addEventListener('close', function () { // também pelo Esc
      atual.remove();
      if (overlay === atual) overlay = null;
    });
    (function ciclo() {
      setTimeout(function () { if (overlay === atual) tentar().then(ciclo); }, 4000);
    })();
  }

  window.navigation.addEventListener('navigate', function (ev) {
    if (liberada) { liberada = false; return; }
    if (!suspeita || !modelo || !ev.cancelable || ev.hashChange || ev.formData || ev.downloadRequest != null) return;
    if (ev.navigationType !== 'push' && ev.navigationType !== 'replace') return;
    // pushState/replaceState não saem da página.
    if (ev.destination.sameDocument || new URL(ev.destination.url).origin !== location.origin) return;
    var url = ev.destination.url;
    var substituir = ev.navigationType === 'replace';
    ev.preventDefault();
    caixaResponde().then(function (ok) { if (ok) ir(url, substituir); else mostrar(url, substituir); });
  });
})();
