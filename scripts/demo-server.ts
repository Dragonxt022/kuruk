/** Servidor da loja de demonstração. Não rode direto: use `node scripts/kuruk demo`. */
import { migrateUp } from '../src/core/database/migrator';
import { runSeeds } from '../src/core/database/seeds';
import { getSqlite } from '../src/core/database/connection';
import { createServer } from '../src/core/server';
import { activateReleasedModules } from '../src/core/license/moduleActivation';
import { saveVisibleModules } from '../src/core/config/businessProfile';
import { activateTestLicense, exitFirstRunState } from '../src/tests/resetTestDb';

if (!process.env.KURUK_DB_PATH?.includes('demo-data')) {
  throw new Error('Rode com: node scripts/kuruk demo (protege o banco de trabalho).');
}

const PORT = Number(process.env.KURUK_PORT);
const base = `http://localhost:${PORT}`;
let cookie = '';

async function api(path: string, body: unknown = {}): Promise<{ id: number }> {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify(body),
  });
  const set = r.headers.get('set-cookie')?.match(/kuruk_session=[^;]+/);
  if (set) cookie = set[0];
  const json = (await r.json().catch(() => null)) as { data?: { id: number } } | null;
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(json)}`);
  return (json?.data ?? json) as { id: number };
}

/** Cliente, peças e caixa aberto: o mínimo para demonstrar venda e condicional. */
async function popular(): Promise<void> {
  const db = getSqlite();
  saveVisibleModules(['commercial', 'finance', 'store', 'nfe']);
  activateReleasedModules(['commercial', 'finance', 'store', 'condicional', 'nfe']);
  await api('/api/auth/login', { username: 'admin', password: 'admin' });
  await api('/api/onboarding/skip');
  await api('/api/commercial/customers', { name: 'Maria (demonstração)', phone: '11999990000' });
  const pecas = [['Vestido floral M', 12990], ['Calça jeans 40', 15990], ['Blusa branca P', 6990]] as const;
  for (const [name, price] of pecas) {
    const { id } = await api('/api/commercial/products', { name, price_cents: price, track_stock: 1 });
    db.prepare('UPDATE products SET track_stock = 1, stock_qty = 10, price_cents = ? WHERE id = ?').run(price, id);
  }
  await api('/api/finance/cash/open', { openingCents: 10000 });
}

async function main(): Promise<void> {
  migrateUp();
  runSeeds();
  const db = getSqlite();
  const nova = !db.prepare('SELECT 1 FROM customers LIMIT 1').get();
  activateTestLicense();
  exitFirstRunState();
  const { app } = await createServer();
  app.listen(PORT, () => {
    void (async () => {
      if (nova) await popular();
      console.log(`[demo] loja de demonstração em ${base} (admin / admin)`);
    })();
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
