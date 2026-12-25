/**
 * Testes: dicas contextuais (cobertura de todas as telas, permissões, recursos e o "já vi" por usuário).
 *
 * KURUK_DB_PATH TEM que vir do ambiente — rode com
 *   node scripts/test-isolated.js src/tests/dicas.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { getSqlite } from '../core/database/connection';
import { createServer } from '../core/server';
import { resetTestDb, activateTestLicense, exitFirstRunState } from './resetTestDb';
import { unwrap } from './testUtils';
import {
  MAX_AUTO_VIEWS,
  TIP_PACKS,
  matchRoute,
  normalizePath,
  signalActive,
  tipsForPage,
  markSeen,
  resetTips,
  type TipsForPage,
} from '../core/tips/service';
import type { TipSignal } from '../core/tips/types';

const PORT = Number(process.env.KURUK_PORT ?? 3857);
const base = `http://localhost:${PORT}`;

let failures = 0;

function check(label: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

async function api(rota: string, cookie?: string, body?: unknown) {
  return fetch(`${base}${rota}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
}

/** Telas que não são de trabalho: impressão (sem cabeçalho, logo sem lâmpada). */
const IMPRESSAO = /(imprimir|cupom|carne|danfe|relatorio\/imprimir|caixa\/:id\/relatorio)$/;

async function main(): Promise<void> {
  resetTestDb();
  migrateUp();
  runSeeds();
  activateTestLicense();
  exitFirstRunState();
  const { app, modules } = await createServer();
  const server = app.listen(PORT);
  const db = getSqlite();

  try {
    const todas = TIP_PACKS.flatMap((p) => p.dicas.map((d) => ({ ...d, modulo: p.modulo, doPack: p.recurso })));

    // ── Conteúdo ────────────────────────────────────────────────────────────
    const ids = todas.map((d) => d.id);
    check('ids únicos', new Set(ids).size === ids.length, ids.filter((id, i) => ids.indexOf(id) !== i).join(', '));
    check('textos curtos (cabem num cartão)', todas.every((d) => d.titulo.length <= 48 && d.texto.length <= 190),
      todas.filter((d) => d.titulo.length > 48 || d.texto.length > 190).map((d) => d.id).join(', '));

    for (const m of modules) {
      const pack = TIP_PACKS.find((p) => p.modulo === m.manifest.id);
      check(`módulo ${m.manifest.id} tem dicas`, !!pack && pack.dicas.length > 0);
      // Toda tela do módulo tem pelo menos uma dica.
      const stack = (m.pagesRouter as unknown as { stack?: { route?: { path: string } }[] })?.stack ?? [];
      for (const layer of stack) {
        const rota = layer.route?.path;
        if (!rota || IMPRESSAO.test(rota)) continue;
        const url = normalizePath(`/app/${m.manifest.id}${rota.replace(/:id/g, '1')}`);
        check(`tela ${url} tem dica`, !!pack?.dicas.some((d) => matchRoute(d.rota, url)));
      }
    }
    for (const rota of ['/', '/notificacoes', '/admin/usuarios', '/admin/cargos', '/admin/auditoria', '/admin/backup',
      '/admin/configuracoes', '/admin/cobrancas', '/admin/integracoes', '/admin/recursos']) {
      check(`tela ${rota} tem dica`, todas.some((d) => d.modulo === 'core' && matchRoute(d.rota, rota)));
    }

    // Permissão ou recurso digitado errado esconderia a dica para sempre, sem erro nenhum.
    const permissoes = new Set((db.prepare('SELECT key FROM permissions').all() as { key: string }[]).map((r) => r.key));
    const recursos = new Set((db.prepare('SELECT key FROM capabilities').all() as { key: string }[]).map((r) => r.key));
    const carregados = new Set(['core', ...modules.map((m) => m.manifest.id)]);
    for (const d of todas.filter((t) => carregados.has(t.modulo))) {
      const perms = [d.permissao, d.link?.permissao].filter((x): x is string => !!x);
      const caps = [d.recurso, d.doPack, d.link?.recurso].filter((x): x is string => !!x);
      const faltam = [...perms.filter((p) => !permissoes.has(p)), ...caps.filter((c) => !recursos.has(c))];
      if (faltam.length) check(`${d.id} cita permissão/recurso que existe`, false, faltam.join(', '));
    }
    check('permissões e recursos citados conferidos', true);

    // ── Situação da loja ────────────────────────────────────────────────────
    const sinais: TipSignal[] = ['sem_produtos', 'sem_clientes', 'sem_fornecedores', 'sem_vendas', 'sem_mesas',
      'sem_cozinha', 'sem_pacientes', 'sem_profissionais', 'caixa_fechado'];
    // Num banco recém-criado não há nada: se a consulta quebrasse (coluna errada), daria false.
    check('todos os sinais consultam o banco', sinais.every(signalActive), sinais.filter((s) => !signalActive(s)).join(', '));

    // ── API ────────────────────────────────────────────────────────────────
    check('sem login não há dicas', (await api('/api/tips?path=/')).status === 401);
    const login = await api('/api/auth/login', undefined, { username: 'admin', password: 'admin' });
    const cookie = `kuruk_session=${/kuruk_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1]}`;
    const dicas = async (rota: string) => unwrap<TipsForPage>(await api(`/api/tips?path=${encodeURIComponent(rota)}`, cookie));

    const produtos = '/app/commercial/produtos';
    let r = await dicas(produtos);
    check('loja vazia: a dica da situação vem primeiro', r.auto === 'commercial.produtos.primeiro', String(r.auto));
    check('dica de recurso desligado não aparece', !r.dicas.some((d) => d.id === 'commercial.produtos.variantes'));
    db.prepare("UPDATE capabilities SET enabled = 1 WHERE key = 'commercial.variantes'").run();
    check('recurso ligado mostra a dica', (await dicas(produtos)).dicas.some((d) => d.id === 'commercial.produtos.variantes'));
    check('link para recurso desligado é omitido', r.dicas.find((d) => d.id === 'commercial.produtos.codigo')?.link === null);

    await api('/api/tips/commercial.produtos.primeiro/seen', cookie, {});
    check('no mesmo dia, a tela não abre outra sozinha', (await dicas(produtos)).auto === null);
    db.prepare("UPDATE user_tips SET last_seen_on = date('now','localtime','-1 day')").run();
    r = await dicas(produtos);
    check('no dia seguinte vem uma inédita', !!r.auto && r.auto !== 'commercial.produtos.primeiro', String(r.auto));

    const escondida = r.auto as string;
    await api(`/api/tips/${escondida}/dismiss`, cookie, {});
    r = await dicas(produtos);
    check('"não mostrar de novo" não volta sozinha', r.auto !== escondida);
    check('mas continua consultável pela lâmpada', r.dicas.find((d) => d.id === escondida)?.ocultada === true);
    check('dica inexistente dá 404', (await api('/api/tips/nao.existe/seen', cookie, {})).status === 404);

    await api('/api/tips/enabled', cookie, { enabled: false });
    r = await dicas('/app/commercial/clientes');
    check('desligadas: nada abre sozinho', !r.ligadas && r.auto === null);
    await api('/api/tips/enabled', cookie, { enabled: true });
    await api('/api/tips/reset', cookie, {});
    r = await dicas(produtos);
    check('"ver todas de novo" esquece o histórico', r.auto === 'commercial.produtos.primeiro' && r.dicas.every((d) => !d.ocultada));

    check('PDV é tela discreta', (await dicas('/app/store/pdv')).discreta === true);
    check('tela de ficha casa com :id', (await dicas('/app/commercial/clientes/42')).dicas.some((d) => d.id === 'commercial.ficha.receber'));
    check('rota parecida não casa', !matchRoute('/app/commercial/clientes/:id', '/app/commercial/clientes/1/compras'));

    db.prepare("INSERT INTO settings (key, value, uuid) VALUES ('estoque.controlar_quantidade', '0', 'dicas-estoque') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
    check('sem controle de estoque, some a dica de estoque', !(await dicas(produtos)).dicas.some((d) => d.id === 'commercial.produtos.estoque'));

    // ── Permissão e usuário ────────────────────────────────────────────────
    const vendedor = { id: 9001, permissions: new Set(['store.sales.create']) };
    const pdv = tipsForPage('/app/store/pdv', vendedor).dicas.map((d) => d.id);
    check('sem permissão de desconto, sem dica de desconto', !pdv.includes('store.pdv.desconto') && pdv.includes('store.pdv.busca'));
    for (let i = 0; i < MAX_AUTO_VIEWS; i++) markSeen(vendedor.id, 'store.pdv.caixa');
    db.prepare('UPDATE user_tips SET last_seen_on = NULL WHERE user_id = ?').run(vendedor.id);
    check('dica ignorada várias vezes para de insistir', tipsForPage('/app/store/pdv', vendedor).auto !== 'store.pdv.caixa');
    check('o histórico é de cada usuário', tipsForPage('/app/store/pdv', { ...vendedor, id: 9002 }).auto === 'store.pdv.caixa');
    resetTips(vendedor.id);

    // ── Tela ───────────────────────────────────────────────────────────────
    const html = await (await api(produtos, cookie)).text();
    check('a tela carrega o script e o estilo', html.includes('/js/dicas.js') && html.includes('/css/dicas.css'));
    const script = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'js', 'dicas.js'), 'utf8');
    check('o script nunca toma o foco nem escuta teclado', !/\.focus\(|addEventListener\('key/.test(script));
  } finally {
    server.close();
  }

  console.log(failures ? `\n${failures} falha(s).` : '\nTudo certo.');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
