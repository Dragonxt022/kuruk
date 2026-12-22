/* Editor das Novidades do site (views/blog-form.ejs). */
(function () {
  var form = document.getElementById('form');
  var body = document.getElementById('body');
  var preview = document.getElementById('preview');
  var msg = document.getElementById('msg');
  var file = document.getElementById('file');
  var coverImg = document.querySelector('#cover img');
  var coverRemove = document.getElementById('cover-remove');
  var cover; // undefined mantém, null remove, data URL troca
  var target = 'cover'; // para onde vai a imagem escolhida: capa ou texto
  var dirty = false;
  var val = function (id) { return document.getElementById(id).value; };

  function post(url, data) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data),
    }).then(function (r) {
      // Sessão vencida volta como página de login, não como JSON.
      if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Sua sessão terminou. Entre de novo em outra aba e tente salvar.');
      return r.json().then(function (d) {
        if (!r.ok) throw Object.assign(new Error(d.error || 'Não foi possível concluir.'), { data: d });
        return d;
      });
    });
  }
  function show(error) {
    msg.textContent = error;
    msg.hidden = !error;
    if (error) msg.scrollIntoView({ block: 'center' });
  }

  // ─── Prévia ───
  var timer;
  var turn = 0;
  function refresh() {
    var mine = ++turn;
    post('/admin/blog/previa', { body: body.value }).then(function (d) {
      if (mine === turn) preview.innerHTML = d.html || '<p class="muted">Comece a escrever para ver aqui.</p>';
    }).catch(function () {});
  }
  form.addEventListener('input', function () { dirty = true; });
  body.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(refresh, 350);
  });
  refresh();

  // ─── Botões de formatação ───
  // execCommand mantém o Ctrl+Z funcionando, o que não acontece ao trocar `value`.
  function insert(text, from, to) {
    body.focus();
    body.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, text)) body.setRangeText(text, from, to, 'end');
    body.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function block(text) {
    var at = body.selectionEnd;
    var before = body.value.slice(0, at);
    var gap = !before || /\n\n$/.test(before) ? '' : /\n$/.test(before) ? '\n' : '\n\n';
    insert(gap + text + '\n\n', at, at);
  }
  function prefixLines(prefix) {
    var from = body.value.lastIndexOf('\n', body.selectionStart - 1) + 1;
    var to = body.value.indexOf('\n', body.selectionEnd);
    if (to < 0) to = body.value.length;
    var text = body.value.slice(from, to).split('\n').map(function (l, i) { return prefix(i) + l.replace(/^(#+|[-*]|\d+[.)])\s+/, ''); }).join('\n');
    insert(text, from, to);
  }
  var tools = {
    h: function () { prefixLines(function () { return '## '; }); },
    ul: function () { prefixLines(function () { return '- '; }); },
    ol: function () { prefixLines(function (i) { return i + 1 + '. '; }); },
    b: function () {
      var from = body.selectionStart;
      var text = body.value.slice(from, body.selectionEnd) || 'texto';
      insert('**' + text + '**', from, body.selectionEnd);
      body.setSelectionRange(from + 2, from + 2 + text.length);
    },
    link: function () {
      var from = body.selectionStart;
      var to = body.selectionEnd;
      var url = window.prompt('Endereço do link:', 'https://');
      if (url && url !== 'https://') insert('[' + (body.value.slice(from, to) || 'texto do link') + '](' + url.trim().replace(/[\s)]/g, encodeURIComponent) + ')', from, to);
    },
    video: function () {
      var url = window.prompt('Link do vídeo no YouTube:');
      if (url) block(url.trim());
    },
    img: function () { target = 'body'; file.click(); },
  };
  document.querySelector('.bl-tools').addEventListener('click', function (e) {
    var b = e.target.closest('[data-tool]');
    if (b) tools[b.dataset.tool]();
  });
  body.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      tools.b();
    }
  });

  // ─── Imagens: diminuídas no navegador antes de subir ───
  function shrink(f, max) {
    return createImageBitmap(f).then(function (bmp) {
      var k = Math.min(1, max / bmp.width);
      var c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      var g = c.getContext('2d');
      // A capa vai nos e-mails, e há programas de e-mail que não abrem WebP.
      var type = target === 'cover' ? 'image/jpeg' : 'image/webp';
      if (type === 'image/jpeg') {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
      }
      g.drawImage(bmp, 0, 0, c.width, c.height);
      return c.toDataURL(type, 0.82);
    }, function () { throw new Error('Não consegui abrir essa imagem. Use JPG, PNG ou WebP.'); });
  }
  document.getElementById('cover-pick').addEventListener('click', function () { target = 'cover'; file.click(); });
  coverRemove.addEventListener('click', function () {
    cover = null;
    dirty = true;
    coverImg.hidden = coverRemove.hidden = true;
  });
  file.addEventListener('change', function () {
    var f = file.files[0];
    file.value = '';
    if (!f) return;
    show('');
    shrink(f, 1280).then(function (data) {
      if (target === 'cover') {
        cover = data;
        dirty = true;
        coverImg.src = data;
        coverImg.hidden = coverRemove.hidden = false;
        return null;
      }
      return post('/admin/blog/imagem', { image: data }).then(function (d) {
        block('![' + f.name.replace(/\.\w+$/, '').replace(/[[\]]/g, '') + '](' + d.url + ')');
      });
    }).catch(function (e) { show(e.message); });
  });

  // ─── Salvar ───
  var buttons = document.querySelectorAll('[data-save]');
  function busy(on) { buttons.forEach(function (b) { b.disabled = on; }); }
  buttons.forEach(function (b) {
    b.addEventListener('click', function () {
      busy(true);
      show('');
      post('/admin/blog/salvar', {
        id: form.dataset.id || null, kind: val('kind'), title: val('title'), summary: val('summary'), body: val('body'),
        youtube: val('youtube'), cover: cover, publish: b.dataset.save === 'publish',
      }).then(function (d) {
        dirty = false;
        location.href = d.redirect;
      }).catch(function (e) {
        // Salvou mas não publicou: as próximas tentativas alteram o mesmo rascunho.
        if (e.data && e.data.id) {
          form.dataset.id = e.data.id;
          cover = undefined;
          dirty = false;
        }
        busy(false);
        show(e.message);
      });
    });
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); });
  window.addEventListener('beforeunload', function (e) { if (dirty) e.preventDefault(); });
})();
