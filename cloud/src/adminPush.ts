/**
 * Aviso no celular (Web Push) para quem atende o suporte.
 *
 * O painel aberto já avisa por polling, mas no celular o navegador dorme: só o push chega
 * com o app fechado. As chaves VAPID nascem sozinhas na primeira vez e ficam em
 * `app_settings` — nada para configurar no servidor. Trocar as chaves invalida as
 * inscrições, então elas nunca são regeradas enquanto existirem.
 */
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { getPool } from './db';
import { loadAdminAccess } from './adminPermissions';

/** Só serviços de push de navegador: o servidor faz POST no endpoint que o cliente manda. */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  /** Avisos com a mesma tag substituem o anterior (um por conversa). */
  tag: string;
}

const hash = (endpoint: string): string => createHash('sha256').update(endpoint).digest('hex');

export function parseSubscription(value: unknown): PushSubscriptionInput | null {
  const s = value as Partial<PushSubscriptionInput> | null;
  const endpoint = s?.endpoint;
  const p256dh = s?.keys?.p256dh;
  const auth = s?.keys?.auth;
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  if (endpoint.length > 2000 || p256dh.length > 255 || auth.length > 255) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname)) return null;
  } catch {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

async function readKeys(): Promise<{ publicKey: string; privateKey: string } | null> {
  const [rows] = await getPool().query(
    "SELECT setting_value FROM app_settings WHERE setting_key = 'push_vapid'",
  );
  const raw = (rows as { setting_value: string | null }[])[0]?.setting_value;
  return raw ? JSON.parse(raw) : null;
}

export async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const saved = await readKeys();
  if (saved) return saved;
  // INSERT IGNORE + releitura: dois pedidos simultâneos terminam com o mesmo par.
  await getPool().query(
    "INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES ('push_vapid', ?)",
    [JSON.stringify(webpush.generateVAPIDKeys())],
  );
  return (await readKeys())!;
}

export async function saveSubscription(username: string, s: PushSubscriptionInput): Promise<void> {
  await getPool().query(
    `INSERT INTO admin_push_subscriptions (endpoint_hash, username, endpoint, p256dh, auth)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE username = VALUES(username), p256dh = VALUES(p256dh), auth = VALUES(auth)`,
    [hash(s.endpoint), username, s.endpoint, s.keys.p256dh, s.keys.auth],
  );
}

export async function removeSubscription(endpoint: string): Promise<void> {
  await getPool().query('DELETE FROM admin_push_subscriptions WHERE endpoint_hash = ?', [hash(endpoint)]);
}

/** Envia para os aparelhos de quem tem acesso ao Suporte. `onlyUser` serve ao botão de teste. */
export async function notifySupport(payload: PushPayload, onlyUser?: string): Promise<number> {
  // Duas consultas em vez de JOIN: evita conflito de collation entre as tabelas (ver 0045).
  // Quem foi excluído do painel não recebe mais nada.
  const [rows] = await getPool().query('SELECT username, endpoint, p256dh, auth FROM admin_push_subscriptions');
  const [users] = await getPool().query('SELECT username FROM admin_users');
  const existing = new Set((users as { username: string }[]).map((u) => u.username));
  const subs = (rows as { username: string; endpoint: string; p256dh: string; auth: string }[])
    .filter((r) => existing.has(r.username) && (!onlyUser || r.username === onlyUser));
  if (!subs.length) return 0;

  const keys = await vapidKeys();
  const allowed = new Map<string, boolean>();
  let sent = 0;
  for (const s of subs) {
    if (!allowed.has(s.username)) {
      allowed.set(s.username, (await loadAdminAccess(s.username)).permissions.has('support'));
    }
    if (!allowed.get(s.username)) continue;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        {
          vapidDetails: { subject: 'https://kuruk.com.br', ...keys },
          TTL: 24 * 3600,
          urgency: 'high',
          timeout: 10_000,
        },
      );
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // Aparelho que desinstalou ou revogou: a inscrição não volta, pode sair.
      if (status === 404 || status === 410) await removeSubscription(s.endpoint);
      else console.error('[push] falha ao enviar aviso:', status ?? e);
    }
  }
  return sent;
}

/** Aviso de mensagem nova do cliente. Nunca derruba nem atrasa o envio da mensagem. */
export function notifyNewSupportMessage(
  ticketId: number,
  companyUuid: string,
  userName: string | null,
  body: string,
): void {
  void (async () => {
    const [rows] = await getPool().query('SELECT name FROM companies WHERE company_uuid = ?', [companyUuid]);
    const company = (rows as { name: string | null }[])[0]?.name || 'Cliente';
    const text = body.replace(/\s+/g, ' ').trim() || 'Enviou um print';
    await notifySupport({
      title: userName ? `${company} · ${userName}` : company,
      body: text.length > 160 ? `${text.slice(0, 159)}…` : text,
      url: `/admin/support/${ticketId}`,
      tag: `ticket-${ticketId}`,
    });
  })().catch((e) => console.error('[push] falha ao avisar o suporte:', e));
}
