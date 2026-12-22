/**
 * Erros dos clientes: API de leitura do suporte (GET /api/admin/client-errors) + versão e
 * detalhe técnico em cada erro enviado pelo app.
 *
 * Valida: sem token / token errado → 401; token certo → lista agrupada por empresa, área e
 * mensagem; o app atual envia a versão e o detalhe (causa) junto do erro; o formato antigo
 * (sem `detail` nem `appVersion`) continua aceito e o detalhe sai do `context`; o painel
 * /admin/errors mostra a versão e o detalhe.
 *
 * Pré-requisitos: MySQL do cloud no ar e migrado (mesmo da fase 6d):
 *   docker compose -f cloud/docker-compose.yml up -d
 *   CLOUD_DB_PORT=3307 npm run kuruk cloud:migrate
 *   node scripts/test-isolated.js src/tests/client-errors-api.ts
 */
import { randomUUID, randomBytes } from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { migrateUp } from '../core/database/migrator';
import { runSeeds } from '../core/database/seeds';
import { getSqlite, closeDb } from '../core/database/connection';
import { settingsRepository } from '../core/repositories/SettingsRepository';
import { describeError } from '../core/logger';
import { recordError, flushTelemetry, registerInventoryProvider } from '../core/telemetry/service';
import { activateTestLicense } from './resetTestDb';

const ROOT = process.cwd();
const TSX = require.resolve('tsx/cli');
const CLOUD_ENV = {
  CLOUD_DB_HOST: '127.0.0.1',
  CLOUD_DB_PORT: process.env.CLOUD_TEST_DB_PORT ?? '3307',
  CLOUD_DB_USER: 'root',
  CLOUD_DB_PASSWORD: 'kuruk',
  CLOUD_DB_NAME: 'kuruk_cloud',
};

let failures = 0;
function check(label: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

function waitForHealth(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => fetch(url).then((r) => (r.ok ? resolve() : retry())).catch(retry);
    const retry = () => {
      if (Date.now() - start > timeoutMs) { reject(new Error(`Timeout ${url}`)); return; }
      setTimeout(tryOnce, 300);
    };
    tryOnce();
  });
}

async function loginAdmin(base: string, user: string, pass: string): Promise<string | null> {
  const r = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: user, password: pass }).toString(),
    redirect: 'manual',
  });
  const m = (r.headers.get('set-cookie') ?? '').match(/kuruk_admin_session=([^;]+)/);
  return m ? `kuruk_admin_session=${m[1]}` : null;
}

interface ApiError {
  company: string | null;
  companyUuid: string;
  scope: string | null;
  message: string | null;
  occurrences: number;
  machines: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  lastDetail: string | null;
  appVersions: string[];
}

async function main(): Promise<void> {
  if (!process.env.KURUK_DB_PATH) throw new Error('KURUK_DB_PATH não definida — rode via scripts/test-isolated.js.');

  const cloudPort = 4673;
  const cloudUrl = `http://localhost:${cloudPort}`;
  const companyUuid = randomUUID();
  const licenseKey = randomUUID();
  const companyName = `Loja Erros ${companyUuid.slice(0, 8)}`;
  const token = randomBytes(32).toString('hex');

  console.log('[setup] provisionando empresa + admin e subindo o cloud...');
  execFileSync(process.execPath, [TSX, 'cloud/src/provision-company.ts', companyUuid, licenseKey, companyName], {
    cwd: ROOT, env: { ...process.env, ...CLOUD_ENV }, stdio: 'inherit',
  });
  execFileSync(process.execPath, [TSX, 'cloud/src/provision-admin.ts', 'adminerros', 'senhaSegura123'], {
    cwd: ROOT, env: { ...process.env, ...CLOUD_ENV }, stdio: 'inherit',
  });
  const cloudProc: ChildProcess = spawn(process.execPath, [TSX, 'cloud/src/server.ts'], {
    cwd: ROOT,
    env: { ...process.env, ...CLOUD_ENV, CLOUD_PORT: String(cloudPort), KURUK_ADMIN_READ_TOKEN: token },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  cloudProc.stderr?.on('data', (d) => process.stderr.write(`[cloud:err] ${d}`));
  await waitForHealth(`${cloudUrl}/api/health`);

  // App local apontando para este cloud, com a licença da empresa provisionada.
  migrateUp();
  runSeeds();
  activateTestLicense();
  const db = getSqlite();
  db.prepare('UPDATE license SET company_uuid = ?, license_key = ?').run(companyUuid, licenseKey);
  settingsRepository.set('sync.server_url', cloudUrl);
  registerInventoryProvider(() => ({ appVersion: '9.9.9-teste' }));

  const query = (qs: string, auth?: string) =>
    fetch(`${cloudUrl}/api/admin/client-errors${qs}`, { headers: auth ? { Authorization: auth } : {} });
  const listFor = async (): Promise<ApiError[]> => {
    const r = await query(`?company=${companyUuid}&days=7&limit=50`, `Bearer ${token}`);
    const body = (await r.json()) as { errors: ApiError[] };
    return body.errors;
  };

  try {
    // ── Autenticação ──
    const noToken = await query('');
    check('sem token → 401', noToken.status === 401, String(noToken.status));
    const wrong = await query('', `Bearer ${token.slice(0, -2)}xx`);
    check('token errado → 401', wrong.status === 401, String(wrong.status));
    const wrongBody = await wrong.text();
    check('401 não devolve dado nenhum', !wrongBody.includes('errors'), wrongBody.slice(0, 80));
    const notBearer = await query('', token);
    check('token sem "Bearer" → 401', notBearer.status === 401, String(notBearer.status));

    const okEmpty = await query(`?company=${companyUuid}`, `Bearer ${token}`);
    check('token certo → 200', okEmpty.status === 200, String(okEmpty.status));
    check('resposta não fica em cache', (okEmpty.headers.get('cache-control') ?? '').includes('no-store'));

    // Só leitura: método de escrita não existe na API.
    const post = await fetch(`${cloudUrl}/api/admin/client-errors`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
    });
    check('POST na API de leitura não é aceito', post.status === 404 || post.status === 405, String(post.status));

    // ── Formato antigo: sem detail nem appVersion, contexto em texto ──
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const oldHeaders = {
      'Content-Type': 'application/json',
      'X-Kuruk-Company': companyUuid,
      'X-Kuruk-License-Key': licenseKey,
      'X-Kuruk-Machine-Id': 'maquina-antiga',
    };
    const oldPost = await fetch(`${cloudUrl}/api/telemetry/errors`, {
      method: 'POST',
      headers: oldHeaders,
      body: JSON.stringify({
        errors: [{
          fingerprint: 'fp-antigo-periodico', scope: 'sync', level: 'error', message: '[periodico] falhou',
          stack: null, context: 'fetch failed', os: 'Windows 10', occurrences: 3, firstSeenAt: now, lastSeenAt: now,
        }],
      }),
    });
    const oldBody = (await oldPost.json().catch(() => ({}))) as { stored?: number };
    check('erro no formato antigo continua aceito', oldPost.status === 200 && oldBody.stored === 1, `${oldPost.status} ${JSON.stringify(oldBody)}`);

    // ── App atual: erro com causa, enviado pelo fluxo real de telemetria ──
    const causa = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    const err = new TypeError('fetch failed', { cause: causa });
    recordError('sync', '[periodico] falhou', describeError(err));
    await flushTelemetry();
    const pending = (db.prepare('SELECT COUNT(*) c FROM telemetry_errors').get() as { c: number }).c;
    check('app enviou e limpou a fila local', pending === 0, `pendentes=${pending}`);

    // ── Lista agrupada ──
    const list = await listFor();
    const group = list.find((e) => e.scope === 'sync' && e.message === '[periodico] falhou');
    check('lista agrupa por empresa + área + mensagem (1 grupo, 2 máquinas)', list.length === 1 && group?.machines === 2, JSON.stringify(list));
    check('grupo soma as ocorrências (3 + 1)', group?.occurrences === 4, String(group?.occurrences));
    check('grupo traz o nome da empresa', group?.company === companyName, String(group?.company));
    check('grupo traz primeira e última ocorrência', !!group?.firstSeenAt && !!group?.lastSeenAt);
    check('erro novo chega com a versão do Kuruk', group?.appVersions.includes('9.9.9-teste') === true, JSON.stringify(group?.appVersions));
    check(
      'erro novo chega com o detalhe técnico (causa)',
      !!group?.lastDetail && group.lastDetail.includes('fetch failed') && group.lastDetail.includes('ECONNRESET'),
      String(group?.lastDetail),
    );
    check('resposta não expõe máquina nem stack', !JSON.stringify(list).includes('maquina-antiga') && !('stack' in (group ?? {})));

    // O detalhe do formato antigo veio do context (linha da máquina antiga).
    const [oldRow] = await (async () => {
      const r = await query(`?company=${encodeURIComponent(companyName)}&scope=sync`, `Bearer ${token}`);
      return ((await r.json()) as { errors: ApiError[] }).errors;
    })();
    check('filtro por nome da empresa e área funciona', !!oldRow && oldRow.companyUuid === companyUuid, JSON.stringify(oldRow));
    const noScope = await query(`?company=${companyUuid}&scope=outra-area`, `Bearer ${token}`);
    check('filtro por área sem resultado → lista vazia', ((await noScope.json()) as { count: number }).count === 0);
    const limited = await query('?days=90&limit=1', `Bearer ${token}`);
    check('limite é respeitado', ((await limited.json()) as { errors: unknown[] }).errors.length <= 1);

    // ── Painel continua abrindo e mostra versão e detalhe ──
    const admin = await loginAdmin(cloudUrl, 'adminerros', 'senhaSegura123');
    check('admin logado', !!admin);
    const page = await fetch(`${cloudUrl}/admin/errors`, { headers: { cookie: admin! } });
    const html = await page.text();
    check('painel de erros abre (200)', page.status === 200, String(page.status));
    check('painel mostra coluna de versão e o detalhe', html.includes('>Versão<') && html.includes('9.9.9-teste') && html.includes('ECONNRESET'));
  } finally {
    cloudProc.kill();
    closeDb();
  }

  console.log(failures === 0 ? '\nErros dos clientes (API + telemetria): TODOS OS TESTES PASSARAM' : `\n${failures} falha(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
