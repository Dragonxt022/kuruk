/*
 * Vídeos do site: troca a capa pelo player do YouTube só depois do clique.
 * Usa o domínio sem cookies do YouTube e um vídeo por vez.
 */
(function () {
  if (window.__kurukVideos) return;
  window.__kurukVideos = true;

  var current = null; // { box, link }

  document.addEventListener('click', function (e) {
    var link = e.target.closest && e.target.closest('[data-video]');
    // Ctrl, Shift ou botão do meio: deixa o navegador abrir no YouTube.
    if (!link || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();

    if (current) current.box.replaceChildren(current.link);

    var box = link.parentNode;
    var frame = document.createElement('iframe');
    frame.src = 'https://www.youtube-nocookie.com/embed/' + link.getAttribute('data-video') + '?autoplay=1&rel=0&playsinline=1&hl=pt-BR';
    frame.title = link.getAttribute('data-title');
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    // O YouTube recusa tocar quando não recebe a origem da página.
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    box.replaceChildren(frame);
    current = { box: box, link: link };
    frame.focus();
  });
})();
