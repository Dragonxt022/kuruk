/**
 * Loja de demonstração PERMANENTE, para mostrar o sistema sem tocar no banco de trabalho.
 *
 * Uso: node scripts/kuruk demo            abre em http://localhost:3871 (admin / admin)
 *      node scripts/kuruk demo --reset    apaga a demonstração e cria de novo
 *
 * Os dados ficam em demo-data/ (fora do git) e são mantidos entre uma execução e outra.
 * O banco precisa estar no ambiente ANTES do processo do servidor começar (ver
 * scripts/test-isolated.js) — por isso este lançador e o demo-server.ts.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'demo-data');
const dbPath = path.join(dataDir, 'database', 'demo.db');

if (process.argv.includes('--reset')) fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

spawn(process.execPath, [require.resolve('tsx/cli'), path.join(__dirname, 'demo-server.ts')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, KURUK_DB_PATH: dbPath, KURUK_PORT: '3871' },
}).on('exit', (code) => process.exit(code ?? 1));
