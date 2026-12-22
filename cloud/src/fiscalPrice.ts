import { getPool } from './db';

/** Adicional mensal da nota fiscal, definido em Planos e preços no painel. */
export interface FiscalOffer {
  /** null = ainda não definido: o cliente não consegue ativar. */
  priceCents: number | null;
  /** null = sem limite informado ao cliente. */
  includedNotes: number | null;
}

const KEY = 'fiscal.offer';

const positive = (v: unknown): number | null => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export async function getFiscalOffer(): Promise<FiscalOffer> {
  const [rows] = await getPool().query('SELECT setting_value FROM app_settings WHERE setting_key = ?', [KEY]);
  const raw = (rows as { setting_value: string | null }[])[0]?.setting_value;
  let saved: Partial<FiscalOffer> | null = null;
  try {
    saved = raw ? (JSON.parse(raw) as Partial<FiscalOffer>) : null;
  } catch {
    console.error('[fiscal] valor da nota fiscal ilegível em app_settings');
  }
  return { priceCents: positive(saved?.priceCents), includedNotes: positive(saved?.includedNotes) };
}

export async function saveFiscalOffer(offer: FiscalOffer): Promise<void> {
  await getPool().query(
    `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [KEY, JSON.stringify(offer)],
  );
}
