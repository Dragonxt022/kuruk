/*
 * Motion das páginas públicas, sem biblioteca externa.
 *
 * - `[data-reveal]` / `[data-reveal-children]`: entrada curta ao rolar até o
 *   elemento. Nada é escondido antes da hora: só anima quem ainda está abaixo
 *   da dobra, e o conteúdo nunca depende deste arquivo para aparecer.
 * - `[data-count]`: contagem crescente dos números.
 *
 * Com "reduzir animações" não faz nada.
 */
(function () {
  if (!('IntersectionObserver' in window)) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  /* Dispara a ação uma vez, quando o elemento está quase entrando na tela. */
  var actions = new Map();
  var io = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        io.unobserve(entry.target);
        actions.get(entry.target)();
      });
    },
    { rootMargin: '0px 0px 80px 0px' },
  );

  function onView(el, fn) {
    actions.set(el, fn);
    io.observe(el);
  }

  function reveal(el, delay) {
    if (!el.animate || el.getBoundingClientRect().top < window.innerHeight) return;
    onView(el, function () {
      el.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], {
        duration: 350,
        delay: delay,
        easing: 'ease-out',
        fill: 'backwards',
      });
    });
  }

  each('[data-reveal]', function (el) {
    reveal(el, 0);
  });
  each('[data-reveal-children]', function (parent) {
    Array.prototype.forEach.call(parent.children, function (child, i) {
      reveal(child, Math.min(i, 5) * 40);
    });
  });

  var format = new Intl.NumberFormat('pt-BR');
  each('[data-count]', function (el) {
    var target = Number(el.getAttribute('data-count')) || 0;
    if (target <= 0) return;
    onView(el, function () {
      var start = performance.now();
      requestAnimationFrame(function step(now) {
        var t = Math.min(1, Math.max(0, (now - start) / 900));
        el.textContent = format.format(Math.round(target * (1 - Math.pow(1 - t, 3))));
        if (t < 1) requestAnimationFrame(step);
      });
    });
  });
})();
