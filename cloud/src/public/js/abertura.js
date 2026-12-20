/*
 * Abertura da página inicial: transforma rolagem e mouse em variáveis CSS
 * (ver css/abertura.css). Só trabalha enquanto a abertura está na tela.
 */
(function () {
  var raiz = document.querySelector('[data-abertura]');
  if (!raiz) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  raiz.classList.add('viva');

  var mouse = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var alvo = { p: 0, x: 0, y: 0 };
  var atual = { p: 0, x: 0, y: 0 };
  var rodando = false;
  var visivel = true;

  function trecho(v, de, ate) {
    var t = Math.min(1, Math.max(0, (v - de) / (ate - de)));
    return t * t * (3 - 2 * t);
  }
  function ler() {
    var r = raiz.getBoundingClientRect();
    alvo.p = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - window.innerHeight)));
  }
  function pintar() {
    var s = raiz.style;
    s.setProperty('--p', atual.p.toFixed(4));
    s.setProperty('--mx', atual.x.toFixed(4));
    s.setProperty('--my', atual.y.toFixed(4));
    s.setProperty('--some', trecho(atual.p, 0.04, 0.34).toFixed(4));
    s.setProperty('--ergue', trecho(atual.p, 0, 0.62).toFixed(4));
    s.setProperty('--abre', trecho(atual.p, 0.42, 0.86).toFixed(4));
    s.setProperty('--prova', trecho(atual.p, 0.5, 0.7).toFixed(4));
    raiz.classList.toggle('sem-texto', atual.p > 0.3);
  }
  function quadro() {
    var parado = true;
    ['p', 'x', 'y'].forEach(function (k) {
      var d = alvo[k] - atual[k];
      if (Math.abs(d) < 0.0005) atual[k] = alvo[k];
      else {
        atual[k] += d * (k === 'p' ? 0.16 : 0.07);
        parado = false;
      }
    });
    pintar();
    rodando = !parado && visivel;
    if (rodando) requestAnimationFrame(quadro);
  }
  function acordar() {
    if (rodando || !visivel) return;
    rodando = true;
    requestAnimationFrame(quadro);
  }

  window.addEventListener('scroll', function () { ler(); acordar(); }, { passive: true });
  window.addEventListener('resize', function () { ler(); acordar(); });
  if (mouse) {
    window.addEventListener('pointermove', function (e) {
      alvo.x = (e.clientX / window.innerWidth) * 2 - 1;
      alvo.y = (e.clientY / window.innerHeight) * 2 - 1;
      acordar();
    }, { passive: true });
  }
  new IntersectionObserver(function (es) { visivel = es[0].isIntersecting; ler(); acordar(); }).observe(raiz);

  ler();
  atual.p = alvo.p;
  pintar();
})();
