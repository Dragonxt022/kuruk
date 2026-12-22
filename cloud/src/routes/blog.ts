import fs from 'node:fs';
import { Router, type Response } from 'express';
import {
  BLOG_KINDS, activateSubscriber, blogImagePath, cleanKinds, countByKind, isKind, kindLabel, leaveSubscriber,
  listPublished, mailReady, publishedBySlug, subscribe, subscriberByToken,
} from '../blog';
import { escapeHtml, firstText, renderBlogMarkdown } from '../blogMarkdown';
import { createRateLimiter } from '../rateLimit';
import { getReleaseInfo } from '../release';
import { siteUrl } from '../siteUrl';

/**
 * Página pública Novidades (/novidades): publicações, feed RSS e assinatura por e-mail.
 * As regras ficam em `src/blog.ts`; o painel, em `routes/adminBlog.ts`.
 */
const PER_PAGE = 12;

const router = Router();
const subscribeLimited = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 8, keyPrefix: 'blog-sub:' });

async function page(res: Response, view: string, data: Record<string, unknown>, status = 200): Promise<void> {
  // Sem servidor de e-mail não há como confirmar a assinatura: o formulário não aparece.
  const [{ version }, canSubscribe] = await Promise.all([getReleaseInfo(), mailReady()]);
  res.status(status).render(view, { downloadUrl: '/baixar', appVersion: version, canSubscribe, kinds: BLOG_KINDS, kindLabel, ...data });
}

/** Tela simples de resposta (pedido recebido, link inválido, assinatura cancelada…). */
function notice(res: Response, title: string, text: string, status = 200): Promise<void> {
  return page(res, 'novidades-aviso', { title, text, subscriber: null }, status);
}

router.get('/', async (req, res) => {
  const counts = await countByKind();
  const kind = isKind(req.query.tipo) ? String(req.query.tipo) : '';
  const total = kind ? (counts[kind] ?? 0) : Object.values(counts).reduce((a, n) => a + n, 0);
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const current = Math.min(pages, Math.max(1, Math.floor(Number(req.query.pagina)) || 1));
  const posts = await listPublished({ kind: kind || undefined, limit: PER_PAGE, offset: (current - 1) * PER_PAGE });
  await page(res, 'novidades', { posts, counts, kind, pages, current });
});

router.get('/feed.xml', async (_req, res) => {
  const base = siteUrl();
  const items = (await listPublished({ limit: 20 })).map((p) => {
    const url = `${base}/novidades/${p.slug}`;
    const date = new Date(`${String(p.published_at).replace(' ', 'T')}Z`);
    return (
      `<item><title>${escapeHtml(p.title)}</title><link>${url}</link><guid>${url}</guid><category>${kindLabel(p.kind)}</category>` +
      `<pubDate>${date.toUTCString()}</pubDate><description>${escapeHtml(p.summary ?? '')}</description></item>`
    );
  });
  res.set('Cache-Control', 'public, max-age=600').type('application/rss+xml').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Novidades do Kuruk</title>' +
      `<link>${base}/novidades</link><description>Artigos, atualizações, vídeos e cursos do Kuruk.</description><language>pt-BR</language>` +
      `${items.join('')}</channel></rss>\n`,
  );
});

router.get('/imagem/:file', (req, res) => {
  const file = blogImagePath(String(req.params.file));
  if (!file || !fs.existsSync(file)) {
    res.status(404).end();
    return;
  }
  // O nome muda a cada envio, então o navegador pode guardar para sempre.
  res.set('Cache-Control', 'public, max-age=31536000, immutable').sendFile(file);
});

router.post('/assinar', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const done = () =>
    notice(res, 'Falta só confirmar', 'Enviamos um e-mail com um link de confirmação. Você só começa a receber depois de confirmar. Se não aparecer em alguns minutos, olhe a caixa de spam.');
  // Campo invisível: só robô preenche.
  if (String(b.website ?? '').trim()) return done();
  const email = String(b.email ?? '').trim().toLowerCase();
  const kinds = cleanKinds(b.tipos);
  if (email.length > 160 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(email)) {
    return notice(res, 'E-mail inválido', 'Confira o endereço e tente de novo.', 400);
  }
  if (!kinds.length) return notice(res, 'Escolha um assunto', 'Marque pelo menos um assunto para receber.', 400);
  if (subscribeLimited(req.ip ?? 'desconhecido')) {
    return notice(res, 'Muitos pedidos seguidos', 'Espere um pouco e tente de novo.', 429);
  }
  try {
    await subscribe(email, kinds, req.ip?.slice(0, 64) ?? null);
  } catch (e) {
    console.error('[blog] falha ao registrar assinatura:', e);
    return notice(res, 'Não conseguimos enviar a confirmação', 'O problema é do nosso lado. Tente de novo mais tarde.', 503);
  }
  return done();
});

/**
 * Confirmar, trocar assuntos e cancelar. Abrir o link não muda nada: filtros de e-mail
 * visitam os links antes da pessoa, então cada ação depende de um botão.
 */
router.get('/assinatura/:token', async (req, res) => {
  const subscriber = await subscriberByToken(req.params.token);
  if (!subscriber) return notice(res, 'Link inválido', 'Este link não vale mais. Assine de novo na página de novidades.', 404);
  res.set('X-Robots-Tag', 'noindex').set('Referrer-Policy', 'no-referrer');
  return page(res, 'novidades-aviso', { title: subscriber.status === 'ativo' ? 'Sua assinatura' : 'Confirme sua assinatura', text: '', subscriber });
});

router.post('/assinatura/:token', async (req, res) => {
  const subscriber = await subscriberByToken(req.params.token);
  if (!subscriber) return notice(res, 'Link inválido', 'Este link não vale mais.', 404);
  const b = (req.body ?? {}) as Record<string, unknown>;
  // "List-Unsubscribe" chega quando a pessoa usa o botão de cancelar do próprio Gmail/Outlook.
  if (b.acao === 'sair' || b['List-Unsubscribe'] === 'One-Click') {
    await leaveSubscriber(subscriber.id);
    return notice(res, 'Assinatura cancelada', 'Você não vai mais receber as novidades do Kuruk por e-mail.');
  }
  const kinds = cleanKinds(b.tipos);
  if (!kinds.length) return notice(res, 'Escolha um assunto', 'Volte e marque pelo menos um assunto, ou cancele a assinatura.', 400);
  await activateSubscriber(subscriber.id, kinds);
  return subscriber.status === 'ativo'
    ? notice(res, 'Preferências salvas', 'Você vai receber só os assuntos que escolheu.')
    : notice(res, 'Assinatura confirmada', 'Pronto. As próximas novidades do Kuruk chegam no seu e-mail.');
});

router.get('/:slug', async (req, res) => {
  const post = await publishedBySlug(req.params.slug);
  if (!post) return notice(res, 'Publicação não encontrada', 'Ela pode ter sido retirada do ar ou o endereço está errado.', 404);
  const summary = post.summary || firstText(post.body_md) || post.title;
  const base = siteUrl();
  const image = post.cover_file ? `${base}/novidades/imagem/${post.cover_file}` : '';
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: post.title,
    description: summary,
    inLanguage: 'pt-BR',
    datePublished: `${String(post.published_at).slice(0, 19).replace(' ', 'T')}Z`,
    mainEntityOfPage: `${base}/novidades/${post.slug}`,
    ...(image && { image }),
    publisher: { '@type': 'Organization', name: 'Kuruk', url: `${base}/` },
  }).replace(/</g, '\\u003c');
  return page(res, 'novidade', {
    post, summary, jsonLd, image, url: `${base}/novidades/${post.slug}`,
    html: renderBlogMarkdown(post.body_md),
    more: await listPublished({ limit: 3, exceptId: post.id }),
  });
});

export default router;
