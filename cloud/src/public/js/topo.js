/*
 * Barra do topo do site: transparente no alto da página e com fundo ao rolar.
 * Sobre a abertura da página inicial o fundo é escuro (data-sobre="cena").
 */
(function () {
  var barra = document.querySelector('.topbar');
  if (!barra) return;
  var cena = document.querySelector('[data-abertura]');
  function ver() {
    barra.toggleAttribute('data-livre', window.scrollY < 12);
    if (cena) {
      if (cena.getBoundingClientRect().bottom > barra.offsetHeight) barra.setAttribute('data-sobre', 'cena');
      else barra.removeAttribute('data-sobre');
    }
  }
  window.addEventListener('scroll', ver, { passive: true });
  window.addEventListener('resize', ver);
  ver();
})();
