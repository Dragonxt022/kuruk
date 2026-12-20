/*
  Service worker do Kuruk servido pela máquina da loja.

  A função principal é deixar o Kuruk instalável como aplicativo (tela cheia, sem a barra
  do navegador) quando ele é aberto por HTTPS ou por localhost. Em acesso pela rede local
  via http:// o navegador nem registra o worker — e o app continua funcionando igual.

  Deliberadamente NÃO guarda HTML autenticado nem resposta de /api/: o servidor é a própria
  máquina da loja, então cachear tela de usuário só criaria risco de mostrar dado antigo
  (ou de outro usuário) sem necessidade.

  A única coisa guardada é a tela "Sem conexão com o caixa" (/offline.html, sem dado
  nenhum da loja), mostrada quando o servidor não responde a uma navegação. Ao mudar
  views/erro.ejs, troque o número do cache para os aparelhos baixarem de novo.
*/
const CACHE = 'kuruk-offline-1';
const TELA_OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.add(new Request(TELA_OFFLINE, { cache: 'reload' }))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith('kuruk-offline-') && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

/* Só a abertura de página é observada, e sempre vai à rede. Se o caixa não responder,
   entra a tela guardada. Dados (/api/), imagens e scripts passam direto. */
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(async (erro) => {
      const guardada = await caches.match(TELA_OFFLINE);
      if (guardada) return guardada;
      throw erro;
    }),
  );
});

/* Clique no aviso de "pedido pronto" (ou em qualquer notificação do Kuruk): foca a aba
   já aberta e leva para a tela de mesas. Sem aba aberta, abre uma nova. */
self.addEventListener('notificationclick', (event) => {
  const target = (event.notification && event.notification.data && event.notification.data.url) || '/app/comandas/mesas';
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        if ('focus' in win) {
          win.focus();
          if ('navigate' in win) win.navigate(target).catch(() => {});
          return;
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
