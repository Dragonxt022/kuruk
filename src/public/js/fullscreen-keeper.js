/*
  Manter em tela cheia (preferência do APARELHO, desligada por padrão).

  Por que existe: quem usa o Kuruk pela rede (tablet/celular da equipe) precisa dele sempre em
  tela cheia, mas o navegador a derruba sozinho: ao trocar de página, ao receber uma
  notificação, ao apertar Voltar/Esc. Pela regra de segurança dos navegadores, um site NÃO pode
  reentrar em tela cheia sem um gesto do usuário (toque, clique ou tecla). Por isso:
    1) com a opção ligada, assim que a tela cheia cai (ou a página abre fora dela) aparece um
       aviso discreto e o PRÓXIMO toque em qualquer lugar da página já volta à tela cheia;
    2) ao ligar a opção (um toque no botão), a tela cheia entra na hora.
  iPhone/iPad (Safari) não oferece a API de tela cheia para páginas: nesse caso a opção avisa
  e sugere instalar o Kuruk na tela inicial.
*/
(function () {
  'use strict';
  if (window.KurukFullscreen) return;

  var KEY = 'kuruk:keep-fullscreen';
  var root = document.documentElement;
  var supported = !!(root.requestFullscreen || root.webkitRequestFullscreen);
  var banner = null;
  var armed = false;

  function readPref() { try { return localStorage.getItem(KEY) === '1'; } catch (_e) { return false; } }
  function savePref(on) { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (_e) {} }
  var enabled = readPref();

  function isFs() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }

  function enter() {
    try {
      var p = root.requestFullscreen
        ? root.requestFullscreen({ navigationUI: 'hide' })
        : root.webkitRequestFullscreen();
      if (p && p.catch) p.catch(function () { /* sem gesto válido: o próximo toque tenta de novo */ });
    } catch (_e) {}
  }

  function onGesture(ev) {
    if (!enabled || isFs()) return;
    // Tocar em "Desligar" (aviso) ou no botão do menu é pedir para PARAR: não reentra antes.
    var t = ev && ev.target;
    if (t && t.closest && t.closest('.fs-keeper-banner, #kuruk-fullscreen-keep-btn')) return;
    enter();
  }

  function arm() {
    if (armed || !supported) return;
    armed = true;
    ['pointerdown', 'touchend', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, onGesture, true);
    });
  }

  function showBanner() {
    if (!enabled || !supported || isFs()) return hideBanner();
    if (banner) return;
    banner = document.createElement('div');
    banner.className = 'fs-keeper-banner';
    banner.setAttribute('role', 'status');
    banner.innerHTML = '<span>Tela cheia desligada — toque para voltar</span>' +
      '<button type="button" class="fs-keeper-off">Desligar</button>';
    banner.querySelector('.fs-keeper-off').addEventListener('click', function (ev) {
      ev.stopPropagation();
      set(false);
    });
    document.body.appendChild(banner);
  }

  function hideBanner() {
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null;
  }

  function refreshButtons() {
    var label = !supported ? 'indisponível' : (enabled ? 'ligado' : 'desligado');
    var s = document.getElementById('kuruk-fullscreen-keep-state');
    if (s) s.textContent = label;
    var b = document.getElementById('kuruk-fullscreen-keep-btn');
    if (b) b.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  }

  function sync() {
    if (enabled && !isFs()) showBanner(); else hideBanner();
    refreshButtons();
  }

  function set(on) {
    if (on && !supported) {
      if (window.showToast) window.showToast('Este aparelho não permite tela cheia pelo navegador. Instale o Kuruk na tela inicial.', 'error');
      return false;
    }
    enabled = !!on;
    savePref(enabled);
    if (enabled) { arm(); if (!isFs()) enter(); }
    sync();
    return enabled;
  }

  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest && ev.target.closest('#kuruk-fullscreen-keep-btn');
    if (!btn) return;
    ev.preventDefault();
    set(!enabled);
  });

  function boot() {
    if (enabled && supported) arm();
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.KurukFullscreen = { isEnabled: function () { return enabled; }, set: set, supported: supported };
})();
