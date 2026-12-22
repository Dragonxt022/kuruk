/**
 * Licença válida não pode cair no modal de "Licença expirada — compre um plano".
 *
 * Regressões reais cobertas aqui (core/license/service.ts + nav.ejs):
 *
 *  1. Chave antiga/órfã gravada no banco. O suporte troca a chave no painel (rotate-key),
 *     ou um banco antigo (kivo.db, backup) volta com uma chave que não existe mais no
 *     servidor. A nuvem passa a responder 401, o desktop nunca mais baixa a validade
 *     renovada e, quando o `valid_until` local passa, a licença virava `expirada` — o
 *     lojista via o modal de compra mesmo com a assinatura em dia no servidor. Agora o
 *     status é `chave_recusada`, o modal pede a chave nova (sem planos) e, colada a chave
 *     certa, a licença volta a `valida`.
 *
 *  2. Assinatura de integridade velha depois de uma renovação. Com o relógio local alguns
 *     segundos à frente do servidor, o `serverTime` da resposta ficava atrás do watermark,
 *     a assinatura não era recalculada sobre a validade nova e a licença caía em
 *     `bloqueada` logo depois de renovar.
 *
 * Roda offline: banco descartável (scripts/test-isolated.js) + fetch da nuvem simulado.
 * Uso: node scripts/test-isolated.js src/tests/license-key-rejected.ts
 */
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { createServer } from '../core/server';
import { closeDb, getSqlite } from '../core/database/connection';
import { settingsRepository } from '../core/repositories/SettingsRepository';
import { setLicense, refreshLicenseFromCloud, validateLicense, getCloudIssue } from '../core/license/service';
import { unwrap } from './testUtils';

const PORT = Number(process.env.KURUK_PORT ?? 3794);
const base = `http://localhost:${PORT}`;
const CLOUD = 'https://cloud.test';
const DAY_MS = 86_400_000;
let failures = 0;

function check(label: string, ok: boolean, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

/** `YYYY-MM-DD HH:MM:SS` em UTC — o formato que a nuvem (MySQL) manda em `validUntil`. */
function sqliteDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

// ─── Nuvem simulada ─────────────────────────────────────────────────────────────
// Só a chave `cloudKey` é aceita; qualquer outra recebe 401, como em cloud/src/auth.ts.
const cloudKey = 'chave-nova';
let cloudValidUntil = sqliteDate(Date.now() + 700 * DAY_MS);
let cloudServerTimeOffsetMs = 0;

const realFetch = globalThis.fetch;
(globalThis as { fetch: unknown }).fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith(CLOUD)) return realFetch(input, init);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.includes('/api/license/validate')) {
    const headers = new Headers(init?.headers);
    if (headers.get('X-Kuruk-License-Key') !== cloudKey) return json(401, { error: 'Credenciais inválidas.', code: 'invalid_credentials' });
    return json(200, {
      plan: 'diamante',
      planLabel: 'Diamante',
      modules: null,
      validUntil: cloudValidUntil,
      supportPhone: null,
      supportEmail: null,
      recoverySecret: null,
      company: null,
      serverTime: new Date(Date.now() + cloudServerTimeOffsetMs).toISOString(),
    });
  }
  // Demais rotas da nuvem (sync, inbox, cardápio...) não interessam a este teste.
  return json(404, { error: 'not found' });
};

async function api(path: string, opts: RequestInit = {}, cookie?: string) {
  return fetch(`${base}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

async function loginAs(u: string, p: string): Promise<string | null> {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
  if (!r.ok) return null;
  const m = (r.headers.get('set-cookie') ?? '').match(/kuruk_session=([^;]+)/);
  return m ? `kuruk_session=${m[1]}` : null;
}

interface StatusBody { status: string; message: string; cloudIssue: string | null; validUntil: string | null }

async function status(cookie: string, refresh = false): Promise<StatusBody> {
  return unwrap<StatusBody>(await api(`/api/license/status${refresh ? '?refresh=1' : ''}`, {}, cookie));
}

async function main() {
  migrateUp();
  runSeeds();
  settingsRepository.set('sync.server_url', CLOUD);

  // Estado do cliente afetado: banco com a chave ANTIGA e a última validade que ela baixou
  // já vencida (10 dias atrás, além dos 3 de tolerância). No servidor a assinatura está em dia.
  setLicense('empresa-teste', 'chave-antiga', 'diamante', sqliteDate(Date.now() - 10 * DAY_MS));

  const { app } = await createServer();
  const server = app.listen(PORT);

  try {
    const admin = await loginAs('admin', 'admin');
    check('login admin', admin !== null);

    // ─── 1. Chave antiga recusada: não é "licença expirada" ───
    const recusada = await status(admin!, true);
    check('servidor recusou a chave antiga (401 registrado)', recusada.cloudIssue === 'credenciais_invalidas', String(recusada.cloudIssue));
    check('status NÃO é expirada com a chave recusada', recusada.status !== 'expirada', recusada.status);
    check('status é chave_recusada', recusada.status === 'chave_recusada', recusada.status);
    check('mensagem pede a chave nova, não compra', /chave nova/.test(recusada.message) && /não é preciso comprar/.test(recusada.message), recusada.message);

    // Modal renderizado nas telas comuns: título e caminho para a chave nova.
    const page = await api('/app/finance/caixa', {}, admin!);
    const html = await page.text();
    check('tela com o modal de licença renderiza (EJS válido)', page.status === 200, String(page.status));
    check('modal conhece o status chave_recusada', html.includes("v.status === 'chave_recusada'") && html.includes('Informar a chave nova'));

    // Dentro da tolerância a barra fala da chave, não de vencimento.
    getSqlite().prepare('UPDATE license SET valid_until = ?').run(sqliteDate(Date.now() - DAY_MS));
    setLicense('empresa-teste', 'chave-antiga'); // regrava a assinatura sobre a data editada
    const tol = await status(admin!);
    check('na tolerância com chave recusada o status segue tolerancia', tol.status === 'tolerancia', tol.status);
    check('mensagem da tolerância fala da chave', /chave de licença/.test(tol.message), tol.message);

    // ─── 2. Lojista cola a chave nova em Configurações → volta a valer ───
    const put = await api('/api/license', {
      method: 'PUT',
      body: JSON.stringify({ companyUuid: 'empresa-teste', licenseKey: 'chave-nova' }),
    }, admin!);
    check('salvar a chave nova responde 200', put.status === 200, String(put.status));
    const curada = await status(admin!);
    check('com a chave nova a licença fica válida', curada.status === 'valida', `${curada.status}: ${curada.message}`);
    check('validade renovada baixada da nuvem', curada.validUntil === cloudValidUntil, String(curada.validUntil));
    check('aviso de chave recusada some', curada.cloudIssue === null, String(curada.cloudIssue));

    // ─── 3. Renovação com o relógio local à frente do servidor não bloqueia ───
    cloudValidUntil = sqliteDate(Date.now() + 900 * DAY_MS);
    cloudServerTimeOffsetMs = -5 * 60_000; // servidor 5 min "atrás" do relógio local
    validateLicense(); // avança o watermark até o agora local, como as telas fazem a todo instante
    await refreshLicenseFromCloud();
    const renovada = validateLicense();
    check('renovação com relógio adiantado não vira bloqueada', renovada.status === 'valida', `${renovada.status}: ${renovada.message}`);
    check('validade da renovação foi aplicada', renovada.validUntil === cloudValidUntil, String(renovada.validUntil));

    // ─── 4. Vencimento de verdade (chave aceita) continua mostrando o modal ───
    cloudServerTimeOffsetMs = 0;
    cloudValidUntil = sqliteDate(Date.now() - 10 * DAY_MS);
    await refreshLicenseFromCloud();
    const vencida = validateLicense();
    check('licença vencida de verdade continua expirada', vencida.status === 'expirada', vencida.status);
    check('sem aviso de chave quando a nuvem aceitou a chave', getCloudIssue().issue === null, String(getCloudIssue().issue));
  } finally {
    (globalThis as { fetch: unknown }).fetch = realFetch;
    server.close();
    closeDb();
  }

  if (failures) {
    console.log(`\nLicença com chave recusada: ${failures} FALHA(S)`);
    process.exit(1);
  }
  console.log('\nLicença com chave recusada: TODOS OS TESTES PASSARAM');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
