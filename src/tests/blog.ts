/**
 * Teste das Novidades do site: escrever, publicar, assinar e enviar por e-mail.
 *
 * Sobe o Kuruk Cloud num banco só deste teste (apagado no fim) e um servidor de e-mail de
 * mentira, e confere: rascunho não aparece no site → publicar mostra → texto perigoso não vira
 * HTML → assinatura só vale depois de confirmar → cada pessoa recebe só o que escolheu →
 * aprovação repetida não envia de novo → quem cancela não recebe → falha do servidor de e-mail
 * não perde ninguém.
 *
 * Pré-requisito: o MySQL do docker compose do cloud no ar.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ROOT = process.cwd();
const CLOUD = path.join(ROOT, 'cloud');
const TSX = require.resolve('tsx/cli');
const DB = 'kuruk_cloud_teste_blog';
const PORT = 4271;
const SMTP_PORT = 4272;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const ENV = {
  ...process.env,
  CLOUD_DB_HOST: '127.0.0.1',
  CLOUD_DB_PORT: '3307',
  CLOUD_DB_USER: 'root',
  CLOUD_DB_PASSWORD: 'kuruk',
  CLOUD_DB_NAME: DB,
  CLOUD_PORT: String(PORT),
  CLOUD_PUBLIC_URL: URL_BASE,
  BLOG_MAIL_TICK_MS: '300',
};
const USER = 'adminblog';
const PASS = 'senhaDoTeste123';

let failures = 0;
function check(label: string, ok: boolean, extra: unknown = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== '' ? ` — ${String(extra).slice(0, 300)}` : ''}`);
  if (!ok) failures++;
}

type Mail = { to: string; raw: string; text: string };

/** Servidor SMTP mínimo: guarda o que chega. `refuse` simula o provedor fora do ar. */
function fakeSmtp() {
  const mails: Mail[] = [];
  const state = { refuse: false };
  const server = net.createServer((s) => {
    if (state.refuse) {
      s.destroy();
      return;
    }
    let buf = '';
    let data = false;
    let to = '';
    s.on('error', () => undefined);
    s.write('220 teste\r\n');
    s.on('data', (d) => {
      buf += d.toString('latin1');
      for (;;) {
        if (data) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          const raw = buf.slice(0, end);
          // Desfaz o quoted-printable para conferir o conteúdo.
          const bytes = raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
          mails.push({ to, raw, text: Buffer.from(bytes, 'latin1').toString('utf8') });
          buf = buf.slice(end + 5);
          data = false;
          s.write('250 ok\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        if (/^RCPT TO/i.test(line)) to = /<([^>]+)>/.exec(line)?.[1] ?? '';
        if (/^DATA/i.test(line)) {
          data = true;
          s.write('354 manda\r\n');
        } else if (/^QUIT/i.test(line)) {
          s.end('221 tchau\r\n');
        } else s.write('250 ok\r\n');
      }
    });
  });
  return new Promise<{ mails: Mail[]; state: typeof state; close(): void }>((resolve) =>
    server.listen(SMTP_PORT, () => resolve({ mails, state, close: () => server.close() })));
}

async function until(fn: () => boolean | Promise<boolean>, ms = 15000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    if (await Promise.resolve(fn()).catch(() => false)) return true;
  }
  return false;
}

let cookie = '';
const get = (p: string) => fetch(URL_BASE + p, { redirect: 'manual', headers: { cookie } });
const html = async (p: string) => (await get(p)).text();
function form(p: string, data: [string, string][]) {
  return fetch(URL_BASE + p, { method: 'POST', redirect: 'manual', headers: { cookie }, body: new URLSearchParams(data) });
}
async function json(p: string, data: unknown) {
  const r = await fetch(URL_BASE + p, {
    method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, string> };
}

async function main(): Promise<void> {
  const mysql = createRequire(path.join(CLOUD, 'package.json'))('mysql2/promise') as {
    createConnection(o: Record<string, unknown>): Promise<{
      query(sql: string, params?: unknown[]): Promise<[Record<string, unknown>[], unknown]>;
      end(): Promise<void>;
    }>;
  };
  const conn = await mysql.createConnection({ host: '127.0.0.1', port: 3307, user: 'root', password: 'kuruk' });
  await conn.query(`DROP DATABASE IF EXISTS ${DB}`);
  await conn.query(`CREATE DATABASE ${DB} CHARACTER SET utf8mb4`);
  await conn.query(`USE ${DB}`);
  const one = async (sql: string, params: unknown[] = []) => (await conn.query(sql, params))[0][0] ?? {};

  const smtp = await fakeSmtp();
  const images: string[] = [];
  let server: ChildProcess | null = null;
  try {
    execFileSync(process.execPath, [TSX, 'src/migrate.ts', 'up'], { cwd: CLOUD, env: ENV, stdio: 'pipe' });
    execFileSync(process.execPath, [TSX, 'src/provision-admin.ts', USER, PASS], { cwd: CLOUD, env: ENV, stdio: 'pipe' });
    for (const [k, v] of [['smtp_host', '127.0.0.1'], ['smtp_port', String(SMTP_PORT)], ['smtp_secure', 'none'], ['smtp_from_email', 'novidades@kuruk.test']]) {
      await conn.query('INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [k, v]);
    }
    server = spawn(process.execPath, [TSX, 'src/server.ts'], { cwd: CLOUD, env: ENV, stdio: ['ignore', 'ignore', 'inherit'] });
    check('cloud no ar', await until(async () => (await fetch(`${URL_BASE}/api/health`)).ok, 30000));

    check('painel exige login', (await get('/admin/blog')).status === 302);
    const login = await form('/admin/login', [['username', USER], ['password', PASS]]);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    check('painel abre com login', (await get('/admin/blog')).status === 200);
    check('página vazia abre', (await html('/novidades')).includes('Ainda não há nada publicado'));

    // ── Escrever e publicar ────────────────────────────────────────────────
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const body = [
      '## Antes de abrir', '', 'Confira o **troco** em https://kuruk.com.br/a_b_c.', '', '- um', '- dois', '',
      '<script>alert(1)</script> [clique](javascript:alert(1)) [site](https://kuruk.com.br/x_y_z)', '', 'https://youtu.be/qeOxdl-HlPU',
    ].join('\n');
    const draft = await json('/admin/blog/salvar', { kind: 'artigo', title: 'Fechar o caixa sem susto!', summary: 'Resumo & teste', body, cover: png });
    check('salva rascunho', draft.status === 200, JSON.stringify(draft.body));
    const a = await one('SELECT * FROM blog_posts WHERE id = ?', [draft.body.id]);
    images.push(String(a.cover_file));
    check('endereço limpo', a.slug === 'fechar-o-caixa-sem-susto', a.slug);
    check('rascunho não aparece no site', (await get(`/novidades/${a.slug}`)).status === 404 && !(await html('/novidades')).includes('sem susto'));
    await form(`/admin/blog/${a.id}/publicar`, []);
    const page = await html(`/novidades/${a.slug}`);
    check('publicado aparece na lista e na própria página', page.includes('Fechar o caixa sem susto!') && (await html('/novidades')).includes('sem susto'));
    check('texto formatado', page.includes('<h2>Antes de abrir</h2>') && page.includes('<strong>troco</strong>') && page.includes('<li>dois</li>'));
    check('texto perigoso não vira HTML', !page.includes('<script>alert') && !page.includes('href="javascript'));
    check('endereço com _ continua inteiro', page.includes('href="https://kuruk.com.br/x_y_z"') && page.includes('href="https://kuruk.com.br/a_b_c"'));
    check('vídeo no texto vira player', page.includes('data-video="qeOxdl-HlPU"'));
    const img = await get(`/novidades/imagem/${a.cover_file}`);
    check('capa é servida', img.status === 200 && img.headers.get('content-type') === 'image/png');
    check('imagem fora da pasta é recusada', (await get('/novidades/imagem/..%2F..%2Fpackage.json')).status === 404);
    const fakeImg = await json('/admin/blog/imagem', { image: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}` });
    check('arquivo que não é imagem é recusado', fakeImg.status === 400);

    await json('/admin/blog/salvar', { id: a.id, kind: 'artigo', title: 'Outro título', summary: '', body });
    const a2 = await one('SELECT slug, cover_file FROM blog_posts WHERE id = ?', [a.id]);
    check('mudar o título não muda o endereço nem a capa', a2.slug === a.slug && a2.cover_file === a.cover_file);
    const same = await json('/admin/blog/salvar', { kind: 'artigo', title: 'Fechar o caixa sem susto', body: 'x' });
    check('título repetido ganha outro endereço', (await one('SELECT slug FROM blog_posts WHERE id = ?', [same.body.id])).slug === `${a.slug}-2`);
    check('sem texto não publica, mas guarda', await json('/admin/blog/salvar', { kind: 'curso', title: 'Curso vazio', body: '', publish: true })
      .then((r) => r.status === 400 && !!r.body.id));
    const vid = await json('/admin/blog/salvar', { kind: 'video', title: 'Uma venda', body: '', youtube: 'https://www.youtube.com/watch?v=fLG7tsn3fa4&t=3', publish: true });
    check('vídeo publica só com o link', vid.status === 200, JSON.stringify(vid.body));
    check('link que não é do YouTube é recusado', (await json('/admin/blog/salvar', { kind: 'video', title: 'Ruim', youtube: 'https://exemplo.com/v', body: '' })).status === 400);

    const [feed, sitemap, llms, home] = await Promise.all(['/novidades/feed.xml', '/sitemap.xml', '/llms.txt', '/'].map(html));
    check('feed, mapa do site, resumo para IA e página inicial citam a publicação', [feed, sitemap, llms, home].every((t) => t.includes(String(a.slug))));
    check('filtro por tipo', !(await html('/novidades?tipo=video')).includes(`/novidades/${a.slug}`));

    // ── Rascunhos automáticos ──────────────────────────────────────────────
    await form('/admin/blog/importar', []);
    const auto = await one("SELECT id, status, cover_file FROM blog_posts WHERE source_key = 'youtube:qeOxdl-HlPU'");
    check('vídeo do canal vira rascunho com capa', auto.status === 'rascunho' && !!auto.cover_file, JSON.stringify(auto));
    await form(`/admin/blog/${auto.id}/excluir`, []);
    const before = Number((await one('SELECT COUNT(*) AS n FROM blog_posts')).n);
    await form('/admin/blog/importar', []);
    check('importar de novo não repete nem traz de volta o excluído', Number((await one('SELECT COUNT(*) AS n FROM blog_posts')).n) === before);

    // ── Assinatura ─────────────────────────────────────────────────────────
    const admin = cookie;
    cookie = '';
    const sign = (email: string, kinds: string[], extra: [string, string][] = []) =>
      form('/novidades/assinar', [['email', email], ...kinds.map((k): [string, string] => ['tipos', k]), ...extra]);
    check('e-mail inválido é recusado', (await sign('nada', ['artigo'])).status === 400);
    await sign('robo@teste.com', ['artigo'], [['website', 'x']]);
    check('robô não entra na lista', !(await one("SELECT id FROM blog_subscribers WHERE email = 'robo@teste.com'")).id);
    await sign('Ana@Teste.com', ['artigo']);
    await sign('ana@teste.com', ['artigo']);
    await sign('beto@teste.com', ['video']);
    await sign('caio@teste.com', ['artigo', 'video']);
    await sign('pendente@teste.com', ['artigo']);
    check('um e-mail de confirmação por pessoa', smtp.mails.length === 4, smtp.mails.map((m) => m.to).join());
    const linkOf = (to: string) => /\/novidades\/assinatura\/[0-9a-f]{48}/.exec(smtp.mails.find((m) => m.to === to)?.text ?? '')?.[0] ?? '/sem-link';
    const status = async (email: string) => (await one('SELECT status FROM blog_subscribers WHERE email = ?', [email])).status;
    await get(linkOf('ana@teste.com'));
    check('abrir o link não confirma sozinho', (await status('ana@teste.com')) === 'pendente');
    for (const [to, kind] of [['ana@teste.com', ['artigo']], ['beto@teste.com', ['video']], ['caio@teste.com', ['artigo', 'video']]] as [string, string[]][]) {
      await form(linkOf(to), [['acao', 'salvar'], ...kind.map((k): [string, string] => ['tipos', k])]);
    }
    check('botão confirma', (await status('ana@teste.com')) === 'ativo');
    check('link inventado é recusado', (await get(`/novidades/assinatura/${'a'.repeat(48)}`)).status === 404);

    // ── Envio ──────────────────────────────────────────────────────────────
    cookie = admin;
    smtp.mails.length = 0;
    const key = '11111111-2222-3333-4444-555555555555';
    const mailing = { posts: [a.id, vid.body.id], subject: 'Novidades da semana', intro: 'Oi, **tudo bem**?', requestKey: key };
    check('teste vai só para quem pediu', (await json('/admin/blog/envio/teste', { ...mailing, to: 'eu@teste.com' })).status === 200 && smtp.mails.length === 1);
    smtp.mails.length = 0;
    smtp.state.refuse = true;
    const sent = await json('/admin/blog/envio', mailing);
    check('envio aprovado para 3 pessoas', decodeURIComponent(sent.body.redirect ?? '').includes('3 pessoa'), JSON.stringify(sent.body));
    check('provedor fora do ar aparece no painel', await until(async () => !!(await one('SELECT last_error FROM blog_campaigns')).last_error));
    smtp.state.refuse = false;
    check('quando volta, todos recebem', await until(async () => (await one('SELECT status FROM blog_campaigns')).status === 'concluida'));
    const to = smtp.mails.map((m) => m.to).sort().join();
    check('uma vez cada, sem os não confirmados', to === 'ana@teste.com,beto@teste.com,caio@teste.com', to);
    const ana = smtp.mails.find((m) => m.to === 'ana@teste.com');
    check('cada um recebe só o que escolheu', !!ana?.text.includes('Outro título') && !ana.text.includes('Uma venda'));
    check('e-mail tem cancelamento de um clique', /List-Unsubscribe-Post: List-Unsubscribe=One-Click/i.test(ana?.raw ?? '') && !!ana?.text.includes(linkOf('ana@teste.com') === '/sem-link' ? '/novidades/assinatura/' : linkOf('ana@teste.com')));
    const again = await json('/admin/blog/envio', { ...mailing, force: true });
    check('aprovar de novo não repete', decodeURIComponent(again.body.redirect ?? '').includes('já tinha sido aprovado'), JSON.stringify(again.body));
    const key2 = key.replace(/^1/, '2');
    check('segundo envio na semana pede confirmação', (await json('/admin/blog/envio', { ...mailing, requestKey: key2 })).status === 409);

    const leave = /\/novidades\/assinatura\/[0-9a-f]{48}/.exec(ana?.text ?? '')?.[0] ?? '/sem-link';
    await form(leave, [['List-Unsubscribe', 'One-Click']]);
    check('cancelamento de um clique funciona', (await status('ana@teste.com')) === 'saiu');
    smtp.mails.length = 0;
    await json('/admin/blog/envio', { ...mailing, requestKey: key2, force: true });
    await until(async () => (await one('SELECT status FROM blog_campaigns ORDER BY id DESC LIMIT 1')).status === 'concluida');
    check('quem cancelou não recebe mais', smtp.mails.map((m) => m.to).sort().join() === 'beto@teste.com,caio@teste.com', smtp.mails.map((m) => m.to).join());

    for (const p of ['', '?aba=assinantes', '?aba=envios', '/nova', `/${a.id}/editar`, '/envio']) {
      check(`tela /admin/blog${p} abre`, (await get(`/admin/blog${p}`)).status === 200);
    }
  } finally {
    server?.kill();
    smtp.close();
    const [files] = await conn.query(`SELECT cover_file FROM ${DB}.blog_posts WHERE cover_file IS NOT NULL`).catch(() => [[]] as [Record<string, unknown>[]]);
    for (const f of new Set([...images, ...files.map((r) => String(r.cover_file))])) fs.rmSync(path.join(CLOUD, 'storage', 'blog', f), { force: true });
    await conn.query(`DROP DATABASE IF EXISTS ${DB}`);
    await conn.end();
  }
  console.log(failures ? `\n${failures} falha(s)` : '\nTudo certo.');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
