/*
  Service worker do painel (escopo /admin/). Serve só para os avisos de suporte: não
  intercepta requisição nem guarda nada em cache — o painel mostra dado de cliente.
*/
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { /* aviso genérico */ }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Kuruk Suporte', {
      body: data.body || 'Chegou uma mensagem de suporte.',
      icon: '/img/icon-192.png',
      badge: '/logo_kuruk-icon_branco.png',
      tag: data.tag,
      renotify: !!data.tag,
      vibrate: [200, 100, 200],
      data: { url: data.url || '/admin/support' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data || {}).url || '/admin/support', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const aberta = list.find((c) => new URL(c.url).pathname.startsWith('/admin'));
      if (!aberta) return self.clients.openWindow(url);
      return aberta.focus().then((c) => (c.url === url ? c : c.navigate(url))).catch(() => self.clients.openWindow(url));
    }),
  );
});
