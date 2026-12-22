import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { getPool } from './db';
import { firstText, renderBlogMarkdown, escapeHtml } from './blogMarkdown';
import { loadSmtpConfig, sendMail } from './mailer';
import { fetchLatestRelease } from './release';
import { siteUrl } from './siteUrl';
import { SITE_VIDEOS } from './siteVideos';

/**
 * Novidades do site: publicações, assinantes e envio por e-mail.
 *
 * Regras do envio: nada sai sem alguém aprovar no painel; cada pessoa recebe só os assuntos
 * que escolheu; os e-mails saem aos poucos, com teto diário, para não estourar o limite do
 * servidor de e-mail nem cair no spam; e não há rastreio de abertura nem de clique.
 */
export const BLOG_KINDS = [
  { key: 'artigo', one: 'Artigo', many: 'Artigos' },
  { key: 'atualizacao', one: 'Atualização', many: 'Atualizações' },
  { key: 'video', one: 'Vídeo', many: 'Vídeos' },
  { key: 'curso', one: 'Curso', many: 'Cursos' },
] as const;
const KIND_KEYS: string[] = BLOG_KINDS.map((k) => k.key);
export const isKind = (v: unknown): v is string => KIND_KEYS.includes(String(v));
export const kindLabel = (key: string): string => BLOG_KINDS.find((k) => k.key === key)?.one ?? key;

const MAIL_PER_MINUTE = Math.max(1, Number(process.env.BLOG_MAIL_PER_MINUTE) || 10);
const MAIL_PER_DAY = Math.max(1, Number(process.env.BLOG_MAIL_PER_DAY) || 400);
const MAX_ATTEMPTS = 3;
/** Canal do Kuruk no YouTube (@kurukoficial), lido pelo feed público, sem chave. */
const YOUTUBE_FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCuywB4ujr_OE5G1fYq67L-A';

export interface BlogPost {
  id: number;
  slug: string;
  kind: string;
  title: string;
  summary: string | null;
  body_md: string;
  youtube_id: string | null;
  cover_file: string | null;
  status: 'rascunho' | 'publicada' | 'descartada';
  source_key: string | null;
  author: string | null;
  published_at: string | null;
  updated_at: string;
}

type Row = Record<string, unknown>;
type Result = { affectedRows: number; insertId: number };

async function rows<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [r] = await getPool().query(sql, params);
  return r as T[];
}
async function run(sql: string, params: unknown[] = []): Promise<Result> {
  const [r] = await getPool().query(sql, params);
  return r as unknown as Result;
}

// ─── Imagens ───

const BLOG_STORAGE_DIR = path.resolve(__dirname, '..', 'storage', 'blog');

/** Caminho no disco de uma imagem publicada, ou null quando o nome não é nosso. */
export function blogImagePath(file: string): string | null {
  return /^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(file) ? path.join(BLOG_STORAGE_DIR, file) : null;
}

function storeImage(buf: Buffer): string | null {
  if (buf.length < 12 || buf.length > 4 * 1024 * 1024) return null;
  // O tipo vem do conteúdo, não do que o navegador declarou.
  let ext: string;
  if (buf[0] === 0xff && buf[1] === 0xd8) ext = 'jpg';
  else if (buf.toString('latin1', 1, 4) === 'PNG') ext = 'png';
  else if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') ext = 'webp';
  else return null;
  const file = `${randomUUID()}.${ext}`;
  fs.mkdirSync(BLOG_STORAGE_DIR, { recursive: true });
  fs.writeFileSync(path.join(BLOG_STORAGE_DIR, file), buf);
  return file;
}

/** Grava uma imagem enviada pelo painel (data URL) e devolve o nome do arquivo. */
export function storeDataUrl(dataUrl: unknown): string | null {
  const m = /^data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  return m ? storeImage(Buffer.from(m[1], 'base64')) : null;
}

function removeImage(file: string | null): void {
  const full = file && blogImagePath(file);
  if (full) fs.rmSync(full, { force: true });
}

// ─── Publicações ───

/** Endereços usados por outras páginas dentro de /novidades. */
const RESERVED_SLUGS = ['assinar', 'assinatura', 'imagem'];

async function freeSlug(title: string, ignoreId = 0): Promise<string> {
  const base =
    title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 100)
      .replace(/^-+|-+$/g, '') || 'novidade';
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (RESERVED_SLUGS.includes(slug)) continue;
    if (!(await rows('SELECT id FROM blog_posts WHERE slug = ? AND id <> ?', [slug, ignoreId])).length) return slug;
  }
}

const PUBLIC = "status = 'publicada' AND published_at <= NOW(3)";

export async function listPublished(opts: { kind?: string; limit: number; offset?: number; exceptId?: number }): Promise<BlogPost[]> {
  const where = [PUBLIC];
  const params: unknown[] = [];
  if (opts.kind) {
    where.push('kind = ?');
    params.push(opts.kind);
  }
  if (opts.exceptId) {
    where.push('id <> ?');
    params.push(opts.exceptId);
  }
  const list = await rows<BlogPost>(
    `SELECT * FROM blog_posts WHERE ${where.join(' AND ')} ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, opts.limit, opts.offset ?? 0],
  );
  return list.map((p) => ({ ...p, summary: p.summary || firstText(p.body_md) || null }));
}

/** Para páginas que não podem cair junto com o banco (início, mapa do site, llms.txt). */
export async function listPublishedSafe(limit: number): Promise<BlogPost[]> {
  try {
    return await listPublished({ limit });
  } catch {
    return [];
  }
}

export async function countByKind(): Promise<Record<string, number>> {
  const list = await rows<{ kind: string; n: number }>(`SELECT kind, COUNT(*) AS n FROM blog_posts WHERE ${PUBLIC} GROUP BY kind`);
  return Object.fromEntries(list.map((r) => [r.kind, Number(r.n)]));
}

export async function publishedBySlug(slug: string): Promise<BlogPost | null> {
  return (await rows<BlogPost>(`SELECT * FROM blog_posts WHERE slug = ? AND ${PUBLIC}`, [slug]))[0] ?? null;
}

export async function postById(id: number): Promise<BlogPost | null> {
  return (await rows<BlogPost>("SELECT * FROM blog_posts WHERE id = ? AND status <> 'descartada'", [id]))[0] ?? null;
}

/** Lista do painel: rascunhos primeiro, com a data do último envio por e-mail. */
export function listForAdmin(): Promise<(BlogPost & { mailed_at: string | null })[]> {
  return rows(
    `SELECT p.*, (SELECT MAX(c.created_at) FROM blog_campaign_posts cp JOIN blog_campaigns c ON c.id = cp.campaign_id
                   WHERE cp.post_id = p.id) AS mailed_at
       FROM blog_posts p WHERE p.status <> 'descartada'
      ORDER BY p.status = 'publicada', COALESCE(p.published_at, p.updated_at) DESC, p.id DESC`,
  );
}

export interface PostInput {
  kind: string;
  title: string;
  summary: string;
  body: string;
  youtubeId: string | null;
  /** undefined mantém a capa atual; null remove. */
  cover?: string | null;
}

export async function savePost(id: number | null, input: PostInput, author: string): Promise<number> {
  const current = id ? await postById(id) : null;
  if (id && !current) throw new Error('Publicação não encontrada.');
  const cover = input.cover === undefined ? (current?.cover_file ?? null) : input.cover;
  const values = [input.kind, input.title, input.summary || null, input.body, input.youtubeId, cover];
  if (!current) {
    const r = await run(
      'INSERT INTO blog_posts (kind, title, summary, body_md, youtube_id, cover_file, author, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [...values, author, await freeSlug(input.title)],
    );
    return r.insertId;
  }
  // Depois de publicada uma vez, o endereço não muda: ele já pode estar em links e e-mails.
  const slug = current.published_at ? current.slug : await freeSlug(input.title, current.id);
  await run(
    'UPDATE blog_posts SET kind = ?, title = ?, summary = ?, body_md = ?, youtube_id = ?, cover_file = ?, slug = ? WHERE id = ?',
    [...values, slug, current.id],
  );
  if (cover !== current.cover_file) removeImage(current.cover_file);
  return current.id;
}

/** Publica e devolve null, ou o motivo de não poder publicar. */
export async function publishPost(id: number): Promise<string | null> {
  const post = await postById(id);
  if (!post) return 'Publicação não encontrada.';
  if (post.kind === 'video' && !post.youtube_id) return 'Informe o endereço do vídeo no YouTube antes de publicar.';
  if (post.kind !== 'video' && !post.body_md.trim()) return 'Escreva o texto antes de publicar.';
  await run("UPDATE blog_posts SET status = 'publicada', published_at = COALESCE(published_at, NOW(3)) WHERE id = ?", [id]);
  return null;
}

export async function unpublishPost(id: number): Promise<void> {
  await run("UPDATE blog_posts SET status = 'rascunho' WHERE id = ? AND status = 'publicada'", [id]);
}

export async function deletePost(id: number): Promise<void> {
  const post = await postById(id);
  if (!post) return;
  if (post.source_key) {
    await run("UPDATE blog_posts SET status = 'descartada', cover_file = NULL WHERE id = ?", [id]);
  } else {
    await run('DELETE FROM blog_posts WHERE id = ?', [id]);
  }
  removeImage(post.cover_file);
}

// ─── Rascunhos automáticos (vídeos do canal e versões novas) ───

type Draft = {
  source: string;
  kind: string;
  title: string;
  summary?: string;
  body: string;
  youtubeId?: string;
  cover?: () => Promise<Buffer | null>;
};

async function insertDraft(d: Draft): Promise<boolean> {
  if ((await rows('SELECT id FROM blog_posts WHERE source_key = ?', [d.source])).length) return false;
  let cover: string | null = null;
  try {
    const buf = await d.cover?.();
    cover = buf ? storeImage(buf) : null;
  } catch {
    // Sem capa: dá para escolher uma no painel.
  }
  const r = await run(
    'INSERT IGNORE INTO blog_posts (slug, kind, title, summary, body_md, youtube_id, cover_file, source_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [await freeSlug(d.title), d.kind, d.title.slice(0, 200), d.summary?.slice(0, 300) ?? null, d.body, d.youtubeId ?? null, cover, d.source],
  );
  if (!r.affectedRows) removeImage(cover);
  return r.affectedRows > 0;
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}

async function channelVideos(): Promise<Draft[]> {
  const res = await fetch(YOUTUBE_FEED, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`YouTube respondeu ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(([, e]): Draft[] => {
    const id = /<yt:videoId>([\w-]{11})</.exec(e)?.[1];
    const title = unescapeXml(/<title>([^<]*)</.exec(e)?.[1] ?? '').trim();
    if (!id || !title) return [];
    // Daqui para baixo a descrição só tem o link do site e as hashtags.
    const text = unescapeXml(/<media:description>([^<]*)</.exec(e)?.[1] ?? '').split(/\n\s*Conheça o Kuruk:|\n\s*#/)[0].trim();
    return [{
      source: `youtube:${id}`,
      kind: 'video',
      title,
      body: text,
      youtubeId: id,
      cover: async () => {
        const img = await fetch(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, { signal: AbortSignal.timeout(8000) });
        return img.ok ? Buffer.from(await img.arrayBuffer()) : null;
      },
    }];
  });
}

/** Cria rascunhos do que ainda não virou publicação. Nunca publica nem envia nada. */
export async function importDrafts(): Promise<{ created: number; failed: string[] }> {
  const failed: string[] = [];
  const drafts: Draft[] = SITE_VIDEOS.map((v) => ({
    source: `youtube:${v.youtubeId}`,
    kind: 'video',
    title: v.title,
    summary: v.text,
    body: '',
    youtubeId: v.youtubeId,
    cover: async () => fs.readFileSync(path.resolve(__dirname, 'public', 'img', 'videos', `${v.slug}.jpg`)),
  }));
  try {
    drafts.push(...(await channelVideos()));
  } catch (e) {
    console.error('[blog] falha ao ler o canal do YouTube:', e);
    failed.push('o canal do YouTube');
  }
  const release = await fetchLatestRelease().catch(() => null);
  if (release) {
    drafts.push({
      source: `versao:${release.version}`,
      kind: 'atualizacao',
      title: `Kuruk ${release.version}: o que mudou`,
      body: release.notes?.trim() ?? '',
    });
  } else {
    failed.push('a lista de versões');
  }
  let created = 0;
  for (const d of drafts) if (await insertDraft(d)) created++;
  if (created) console.log(`[blog] ${created} rascunho(s) criado(s).`);
  return { created, failed };
}

// ─── Assinantes ───

export interface Subscriber {
  id: number;
  email: string;
  kinds: string;
  status: 'pendente' | 'ativo' | 'saiu';
  token: string;
  created_at: string;
  confirmed_at: string | null;
}

export function cleanKinds(v: unknown): string[] {
  const list = (Array.isArray(v) ? v : [v]).map(String);
  return KIND_KEYS.filter((k) => list.includes(k));
}

const manageUrl = (token: string) => `${siteUrl()}/novidades/assinatura/${token}`;

/**
 * Pedido de assinatura: só vale depois que a pessoa confirma pelo e-mail. Quem já assina
 * recebe o link das preferências, e a resposta na tela é a mesma nos dois casos, para o
 * formulário não revelar quem está na lista.
 */
export async function subscribe(email: string, kinds: string[], ip: string | null): Promise<void> {
  const token = randomBytes(24).toString('hex');
  await run('INSERT IGNORE INTO blog_subscribers (email, kinds, token, ip) VALUES (?, ?, ?, ?)', [email, kinds.join(','), token, ip]);
  // Espera entre e-mails para o mesmo endereço, senão o formulário serviria para importunar alguém.
  const claimed = await run(
    'UPDATE blog_subscribers SET last_mail_at = NOW(3) WHERE email = ? AND (last_mail_at IS NULL OR last_mail_at < NOW(3) - INTERVAL 10 MINUTE)',
    [email],
  );
  if (!claimed.affectedRows) return;
  const sub = (await rows<Subscriber>('SELECT * FROM blog_subscribers WHERE email = ?', [email]))[0];
  const active = sub.status === 'ativo';
  if (!active) {
    await run("UPDATE blog_subscribers SET status = 'pendente', kinds = ?, token = ?, ip = ?, left_at = NULL WHERE id = ?", [
      kinds.join(','), token, ip, sub.id,
    ]);
  }
  const url = manageUrl(active ? sub.token : token);
  const line = active
    ? 'Este e-mail já recebe as novidades do Kuruk. Para trocar os assuntos ou cancelar, use o botão.'
    : 'Recebemos um pedido para enviar as novidades do Kuruk para este e-mail. Confirme para começar a receber.';
  const button = active ? 'Ver minha assinatura' : 'Confirmar assinatura';
  try {
    await sendMail({
      to: email,
      subject: active ? 'Sua assinatura das novidades do Kuruk' : 'Confirme sua assinatura das novidades do Kuruk',
      text: `${line}\n\n${button}: ${url}\n\nSe não foi você, ignore este e-mail.`,
      html: mailLayout(
        `<p style="margin:0 0 20px">${line}</p>${mailButton(url, button)}` +
          '<p style="margin:24px 0 0;color:#6b6b76;font-size:14px">Se não foi você, ignore este e-mail.</p>',
      ),
    });
  } catch (e) {
    // Não saiu: libera a nova tentativa na hora.
    await run('UPDATE blog_subscribers SET last_mail_at = NULL WHERE id = ?', [sub.id]);
    throw e;
  }
}

export async function subscriberByToken(token: string): Promise<Subscriber | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  return (await rows<Subscriber>('SELECT * FROM blog_subscribers WHERE token = ?', [token]))[0] ?? null;
}

/** Confirma a assinatura ou troca os assuntos de quem já assina. */
export async function activateSubscriber(id: number, kinds: string[]): Promise<void> {
  await run(
    "UPDATE blog_subscribers SET status = 'ativo', kinds = ?, confirmed_at = COALESCE(confirmed_at, NOW(3)), left_at = NULL WHERE id = ?",
    [kinds.join(','), id],
  );
}

export async function leaveSubscriber(id: number): Promise<void> {
  await run("UPDATE blog_subscribers SET status = 'saiu', left_at = NOW(3) WHERE id = ?", [id]);
}

export async function deleteSubscriber(id: number): Promise<void> {
  await run('DELETE FROM blog_subscribers WHERE id = ?', [id]);
}

export function listSubscribers(): Promise<Subscriber[]> {
  return rows<Subscriber>("SELECT * FROM blog_subscribers ORDER BY FIELD(status, 'ativo', 'pendente', 'saiu'), created_at DESC LIMIT 2000");
}

// ─── E-mail ───

function mailButton(url: string, label: string): string {
  return (
    `<a href="${escapeHtml(url)}" style="display:inline-block;padding:13px 22px;border-radius:8px;background:#ff8000;` +
    `color:#1a0f08;font-weight:700;text-decoration:none">${escapeHtml(label)}</a>`
  );
}

function mailLayout(content: string, footer = 'Kuruk · kuruk.com.br'): string {
  return (
    '<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f2f0f1">' +
    '<div style="max-width:600px;margin:0 auto;padding:28px 16px;font-family:Segoe UI,Arial,sans-serif;font-size:16px;line-height:1.55;color:#1e1e2a">' +
    `<a href="${siteUrl()}/"><img src="${siteUrl()}/img/landing/logo_kuruk-horizontal.png" alt="Kuruk" width="130" style="display:block;border:0;margin:0 0 20px"></a>` +
    `<div style="background:#ffffff;border-radius:12px;padding:26px 24px">${content}</div>` +
    `<p style="margin:18px 4px 0;color:#6b6b76;font-size:13px">${footer}</p></div></body></html>`
  );
}

export interface Mailing {
  subject: string;
  intro: string;
  posts: BlogPost[];
}

/** Monta o e-mail de novidades. Sem `token` (prévia e teste), o link de saída leva à página geral. */
export function buildNewsMail(m: Mailing, token: string | null): { subject: string; text: string; html: string; headers?: Record<string, string> } {
  const manage = token ? manageUrl(token) : `${siteUrl()}/novidades`;
  const posts = m.posts.map((p) => ({ ...p, url: `${siteUrl()}/novidades/${p.slug}`, lead: p.summary || firstText(p.body_md) }));
  const items = posts.map((p, i) => {
    const image = p.cover_file
      ? `<a href="${p.url}"><img src="${siteUrl()}/novidades/imagem/${p.cover_file}" alt="" width="552" style="display:block;width:100%;height:auto;border:0;border-radius:8px;margin:0 0 14px"></a>`
      : '';
    return (
      `<div style="${i ? 'border-top:1px solid #eae8ea;margin-top:24px;padding-top:24px' : ''}">${image}` +
      `<h2 style="margin:0 0 6px;font-size:21px;line-height:1.3"><a href="${p.url}" style="color:#1e1e2a;text-decoration:none">${escapeHtml(p.title)}</a></h2>` +
      (p.lead ? `<p style="margin:0 0 14px">${escapeHtml(p.lead)}</p>` : '') +
      `<a href="${p.url}" style="color:#b45309;font-weight:700">${p.kind === 'video' ? 'Assistir' : 'Ler no site'}</a></div>`
    );
  });
  const intro = m.intro.trim() ? `<div style="margin:0 0 22px">${renderBlogMarkdown(m.intro)}</div>` : '';
  return {
    subject: m.subject,
    text: [
      m.intro.trim(),
      ...posts.map((p) => [p.title, p.lead, p.url].filter(Boolean).join('\n')),
      `Trocar assuntos ou cancelar: ${manage}`,
    ].filter(Boolean).join('\n\n'),
    html: mailLayout(
      intro + items.join(''),
      `Você recebe este e-mail porque assinou as novidades do Kuruk. <a href="${manage}" style="color:#6b6b76">Trocar assuntos ou cancelar</a>`,
    ),
    ...(token && { headers: { 'List-Unsubscribe': `<${manage}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
  };
}

export async function mailReady(): Promise<boolean> {
  return (await loadSmtpConfig()) !== null;
}

export async function publishedByIds(ids: number[]): Promise<BlogPost[]> {
  if (!ids.length) return [];
  return rows<BlogPost>(`SELECT * FROM blog_posts WHERE id IN (?) AND ${PUBLIC} ORDER BY published_at DESC, id DESC`, [ids]);
}

/** Último envio nos últimos 7 dias, se houver. */
export async function recentCampaign(): Promise<{ subject: string; created_at: string } | null> {
  return (
    (await rows<{ subject: string; created_at: string }>(
      "SELECT subject, created_at FROM blog_campaigns WHERE status <> 'cancelada' AND created_at > NOW(3) - INTERVAL 7 DAY ORDER BY id DESC LIMIT 1",
    ))[0] ?? null
  );
}

/** Aprova o envio e monta a fila. Repetir a mesma `requestKey` não cria outro (devolve 0). */
export async function startCampaign(m: Mailing, requestKey: string, author: string): Promise<number> {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [ins] = await conn.query('INSERT IGNORE INTO blog_campaigns (request_key, subject, intro, created_by) VALUES (?, ?, ?, ?)', [
      requestKey, m.subject, m.intro || null, author,
    ]);
    const { affectedRows, insertId: id } = ins as Result;
    if (!affectedRows) {
      await conn.rollback();
      return 0;
    }
    await conn.query('INSERT INTO blog_campaign_posts (campaign_id, post_id, position) VALUES ?', [m.posts.map((p, i) => [id, p.id, i])]);
    const [queued] = await conn.query(
      `INSERT INTO blog_deliveries (campaign_id, subscriber_id)
       SELECT ?, s.id FROM blog_subscribers s
        WHERE s.status = 'ativo'
          AND EXISTS (SELECT 1 FROM blog_campaign_posts cp JOIN blog_posts p ON p.id = cp.post_id
                       WHERE cp.campaign_id = ? AND FIND_IN_SET(p.kind, s.kinds))`,
      [id, id],
    );
    const total = (queued as Result).affectedRows;
    if (!total) throw new Error('Nenhum assinante ativo escolheu esses assuntos.');
    await conn.commit();
    return total;
  } catch (e) {
    await conn.rollback().catch(() => undefined);
    throw e;
  } finally {
    conn.release();
  }
}

export async function cancelCampaign(id: number): Promise<void> {
  await run("UPDATE blog_campaigns SET status = 'cancelada', finished_at = NOW(3) WHERE id = ? AND status = 'enviando'", [id]);
  await run("UPDATE blog_deliveries SET status = 'cancelada' WHERE campaign_id = ? AND status = 'pendente'", [id]);
}

export function listCampaigns(): Promise<Row[]> {
  return rows(
    `SELECT c.*, d.total, d.sent, d.failed
       FROM blog_campaigns c
       LEFT JOIN (SELECT campaign_id, COUNT(*) AS total, SUM(status = 'enviada') AS sent, SUM(status = 'falhou') AS failed
                    FROM blog_deliveries GROUP BY campaign_id) d ON d.campaign_id = c.id
      ORDER BY c.id DESC LIMIT 50`,
  );
}

/**
 * O servidor recusou aquele endereço ou aquela mensagem. Qualquer outra falha (senha, rede,
 * configuração) é do servidor de e-mail: para a rodada e não conta contra a pessoa.
 */
function isRecipientFailure(e: unknown): boolean {
  return /^(EENVELOPE|EMESSAGE)$/.test((e as { code?: string }).code ?? '');
}

let sending = false;

/** Uma rodada da fila: no máximo `MAIL_PER_MINUTE` e-mails, respeitando o teto do dia. */
async function processMailQueue(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    const campaign = (await rows<{ id: number; subject: string; intro: string | null }>(
      "SELECT id, subject, intro FROM blog_campaigns WHERE status = 'enviando' ORDER BY id LIMIT 1",
    ))[0];
    if (campaign) await sendBatch(campaign);
  } finally {
    sending = false;
  }
}

async function sendBatch(campaign: { id: number; subject: string; intro: string | null }): Promise<void> {
  const today = Number((await rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM blog_deliveries WHERE status = 'enviada' AND updated_at > NOW(3) - INTERVAL 1 DAY",
  ))[0].n);
  const limit = Math.min(MAIL_PER_MINUTE, MAIL_PER_DAY - today);
  if (limit <= 0) return;
  const posts = await rows<BlogPost>(
    `SELECT p.* FROM blog_campaign_posts cp JOIN blog_posts p ON p.id = cp.post_id
      WHERE cp.campaign_id = ? AND p.status = 'publicada' ORDER BY cp.position`,
    [campaign.id],
  );
  const queue = await rows<{ subscriber_id: number; attempts: number; email: string; kinds: string; token: string; active: number }>(
    `SELECT d.subscriber_id, d.attempts, s.email, s.kinds, s.token, s.status = 'ativo' AS active
       FROM blog_deliveries d JOIN blog_subscribers s ON s.id = d.subscriber_id
      WHERE d.campaign_id = ? AND d.status = 'pendente' AND (d.attempts = 0 OR d.updated_at < NOW(3) - INTERVAL 15 MINUTE)
      ORDER BY d.attempts, d.subscriber_id LIMIT ?`,
    [campaign.id, limit],
  );
  const mark = (id: number, status: string, attempts: number, error: string | null) =>
    run('UPDATE blog_deliveries SET status = ?, attempts = ?, error = ?, updated_at = NOW(3) WHERE campaign_id = ? AND subscriber_id = ?', [
      status, attempts, error, campaign.id, id,
    ]);
  for (const d of queue) {
    const mine = posts.filter((p) => d.kinds.split(',').includes(p.kind));
    if (!d.active || !mine.length) {
      await mark(d.subscriber_id, 'cancelada', d.attempts, null);
      continue;
    }
    // Marca antes de enviar: se o processo cair no meio, a pessoa não recebe duas vezes.
    const claimed = await run(
      "UPDATE blog_deliveries SET status = 'enviando', updated_at = NOW(3) WHERE campaign_id = ? AND subscriber_id = ? AND status = 'pendente'",
      [campaign.id, d.subscriber_id],
    );
    if (!claimed.affectedRows) continue;
    try {
      await sendMail({ to: d.email, ...buildNewsMail({ subject: campaign.subject, intro: campaign.intro ?? '', posts: mine }, d.token) });
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      if (!isRecipientFailure(e)) {
        await mark(d.subscriber_id, 'pendente', d.attempts, null);
        await run('UPDATE blog_campaigns SET last_error = ? WHERE id = ?', [message, campaign.id]);
        return;
      }
      await mark(d.subscriber_id, d.attempts + 1 >= MAX_ATTEMPTS ? 'falhou' : 'pendente', d.attempts + 1, message);
      continue;
    }
    await mark(d.subscriber_id, 'enviada', d.attempts + 1, null);
  }
  await run('UPDATE blog_campaigns SET last_error = NULL WHERE id = ?', [campaign.id]);
  await run(
    `UPDATE blog_campaigns SET status = 'concluida', finished_at = NOW(3)
      WHERE id = ? AND status = 'enviando'
        AND NOT EXISTS (SELECT 1 FROM blog_deliveries d WHERE d.campaign_id = ? AND d.status IN ('pendente', 'enviando'))`,
    [campaign.id, campaign.id],
  );
}

/** Tarefas de fundo: fila de e-mail a cada minuto; rascunhos e limpeza a cada 3 horas. */
export function startBlogJobs(): void {
  const safe = (label: string, fn: () => Promise<unknown>) => () => {
    fn().catch((e) => console.error(`[blog] falha em ${label}:`, e));
  };
  const resume = safe('retomar a fila', () =>
    // Ficou "enviando" de um processo que caiu: não dá para saber se saiu, então não repete.
    run("UPDATE blog_deliveries SET status = 'falhou', error = 'O servidor reiniciou durante o envio.' WHERE status = 'enviando'"));
  const queue = safe('enviar e-mails', processMailQueue);
  const routine = safe('importar rascunhos', async () => {
    await run("DELETE FROM blog_subscribers WHERE status = 'pendente' AND confirmed_at IS NULL AND created_at < NOW(3) - INTERVAL 30 DAY");
    await importDrafts();
  });
  resume();
  setInterval(queue, Number(process.env.BLOG_MAIL_TICK_MS) || 60e3).unref?.();
  setTimeout(routine, 20e3).unref?.();
  setInterval(routine, 3 * 3600e3).unref?.();
}
