import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { requireAdminAuth, type AdminRequest } from '../adminAuth';
import {
  BLOG_KINDS, buildNewsMail, cancelCampaign, deletePost, deleteSubscriber, importDrafts, isKind, kindLabel,
  listCampaigns, listForAdmin, listSubscribers, mailReady, postById, publishPost, publishedByIds, recentCampaign,
  savePost, startCampaign, storeDataUrl, unpublishPost, type Mailing,
} from '../blog';
import { renderBlogMarkdown, youtubeId } from '../blogMarkdown';
import { sendMail } from '../mailer';

/** Painel das Novidades do site (/admin/blog): escrever, publicar, assinantes e envio por e-mail. */
const router = Router();
router.use(requireAdminAuth);

const TABS = ['publicacoes', 'assinantes', 'envios'];
const back = (tab: string, key: 'ok' | 'erro', text: string) => `/admin/blog?aba=${tab}&${key}=${encodeURIComponent(text)}`;
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

router.get('/', async (req, res) => {
  const tab = TABS.includes(String(req.query.aba)) ? String(req.query.aba) : TABS[0];
  const [posts, subscribers, campaigns, ready] = await Promise.all([listForAdmin(), listSubscribers(), listCampaigns(), mailReady()]);
  res.render('blog', {
    tab, posts, subscribers, campaigns, ready, kindLabel,
    ok: text(req.query.ok, 200), error: text(req.query.erro, 200),
  });
});

router.post('/importar', async (_req, res) => {
  const { created, failed } = await importDrafts();
  const found = created ? `${created} rascunho(s) novo(s)` : 'nada novo para importar';
  res.redirect(failed.length ? back('publicacoes', 'erro', `${found}. Não consegui consultar ${failed.join(' e ')}.`) : back('publicacoes', 'ok', found));
});

// ─── Escrever ───

router.get('/nova', (_req, res) => res.render('blog-form', { post: null, kinds: BLOG_KINDS }));

router.get('/:id/editar', async (req, res) => {
  const post = await postById(Number(req.params.id));
  if (!post) return res.redirect(back('publicacoes', 'erro', 'Publicação não encontrada.'));
  return res.render('blog-form', { post, kinds: BLOG_KINDS });
});

router.post('/previa', (req, res) => {
  res.json({ html: renderBlogMarkdown(String(req.body?.body ?? '').slice(0, 200_000)) });
});

router.post('/imagem', (req, res) => {
  const file = storeDataUrl(req.body?.image);
  if (!file) return res.status(400).json({ error: 'Use uma imagem JPG, PNG ou WebP de até 4 MB.' });
  return res.json({ file, url: `/novidades/imagem/${file}` });
});

/** Salva (e publica, se pedido). O corpo vem em JSON porque a capa viaja como data URL. */
router.post('/salvar', async (req: AdminRequest, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const fail = (error: string) => res.status(400).json({ error });
  const title = text(b.title, 200);
  const body = String(b.body ?? '').replace(/\r\n/g, '\n').trim();
  const video = text(b.youtube, 300);
  if (title.length < 3) return fail('Escreva um título.');
  if (!isKind(b.kind)) return fail('Escolha o tipo da publicação.');
  if (body.length > 200_000) return fail('O texto passou do tamanho máximo.');
  const videoId = video ? youtubeId(video) : null;
  if (video && !videoId) return fail('Não reconheci o endereço do vídeo. Cole o link do YouTube.');

  let cover: string | null | undefined;
  if (b.cover === null) cover = null;
  else if (b.cover) {
    cover = storeDataUrl(b.cover);
    if (!cover) return fail('Use uma capa JPG, PNG ou WebP de até 4 MB.');
  }
  const currentId = Number(b.id) || null;
  if (currentId && !(await postById(currentId))) return fail('Publicação não encontrada.');
  const id = await savePost(currentId, { kind: b.kind, title, summary: text(b.summary, 300), body, youtubeId: videoId, cover }, req.adminUsername ?? '');
  if (b.publish) {
    const reason = await publishPost(id);
    if (reason) return res.status(400).json({ error: `Salvei como rascunho. ${reason}`, id });
  }
  return res.json({ id, redirect: back('publicacoes', 'ok', b.publish ? 'publicação no ar' : 'alterações salvas') });
});

router.post('/:id/publicar', async (req, res) => {
  const reason = await publishPost(Number(req.params.id));
  res.redirect(reason ? back('publicacoes', 'erro', reason) : back('publicacoes', 'ok', 'publicação no ar'));
});

router.post('/:id/despublicar', async (req, res) => {
  await unpublishPost(Number(req.params.id));
  res.redirect(back('publicacoes', 'ok', 'publicação retirada do site'));
});

router.post('/:id/excluir', async (req, res) => {
  await deletePost(Number(req.params.id));
  res.redirect(back('publicacoes', 'ok', 'publicação excluída'));
});

router.post('/assinantes/:id/excluir', async (req, res) => {
  await deleteSubscriber(Number(req.params.id));
  res.redirect(back('assinantes', 'ok', 'assinante excluído'));
});

// ─── Enviar por e-mail ───

async function readMailing(b: Record<string, unknown>): Promise<Mailing | string> {
  const ids = (Array.isArray(b.posts) ? b.posts : [b.posts]).map(Number).filter((n) => n > 0);
  const posts = await publishedByIds(ids);
  const subject = text(b.subject, 160).replace(/\s+/g, ' ');
  if (!posts.length) return 'Escolha pelo menos uma publicação.';
  if (posts.length > 10) return 'Escolha no máximo 10 publicações por e-mail.';
  if (!subject) return 'Escreva o assunto do e-mail.';
  return { subject, intro: text(b.intro, 3000), posts };
}

router.get('/envio', async (_req, res) => {
  const [posts, subscribers, recent, ready] = await Promise.all([listForAdmin(), listSubscribers(), recentCampaign(), mailReady()]);
  res.render('blog-envio', {
    posts: posts.filter((p) => p.status === 'publicada').slice(0, 40),
    audience: subscribers.filter((s) => s.status === 'ativo').map((s) => s.kinds.split(',')),
    recent, ready, kindLabel, requestKey: randomUUID(),
  });
});

router.post('/envio/previa', async (req, res) => {
  const m = await readMailing(req.body ?? {});
  if (typeof m === 'string') return res.status(400).json({ error: m });
  return res.json({ html: buildNewsMail(m, null).html });
});

router.post('/envio/teste', async (req, res) => {
  const m = await readMailing(req.body ?? {});
  if (typeof m === 'string') return res.status(400).json({ error: m });
  const to = text(req.body?.to, 160);
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)) return res.status(400).json({ error: 'Informe um e-mail válido para o teste.' });
  const mail = buildNewsMail(m, null);
  try {
    await sendMail({ to, ...mail, subject: `[Teste] ${mail.subject}` });
  } catch (e) {
    return res.status(502).json({ error: `O servidor de e-mail recusou: ${e instanceof Error ? e.message : String(e)}` });
  }
  return res.json({ ok: `Teste enviado para ${to}.` });
});

router.post('/envio', async (req: AdminRequest, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const m = await readMailing(b);
  if (typeof m === 'string') return res.status(400).json({ error: m });
  if (!(await mailReady())) return res.status(400).json({ error: 'Configure o servidor de e-mail em Configurações antes de enviar.' });
  if (!/^[0-9a-f-]{36}$/.test(String(b.requestKey))) return res.status(400).json({ error: 'Recarregue a página e tente de novo.' });
  if (!b.force && (await recentCampaign())) {
    return res.status(409).json({ error: 'Já houve um envio nos últimos 7 dias. Marque a opção de enviar mesmo assim para continuar.' });
  }
  try {
    const total = await startCampaign(m, String(b.requestKey), req.adminUsername ?? '');
    return res.json({ redirect: back('envios', 'ok', total ? `envio aprovado para ${total} pessoa(s)` : 'este envio já tinha sido aprovado') });
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

router.post('/envios/:id/cancelar', async (req, res) => {
  await cancelCampaign(Number(req.params.id));
  res.redirect(back('envios', 'ok', 'envio cancelado para quem ainda não tinha recebido'));
});

export default router;
