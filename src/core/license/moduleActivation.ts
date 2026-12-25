import { getSqlite } from '../database/connection';
import { settingsRepository } from '../repositories/SettingsRepository';
import { getVisibleModulesOverride, saveVisibleModules } from '../config/businessProfile';
import { stableUuid } from '../../shared/uuid';
import { createLogger } from '../logger';

/**
 * "O administrador ativou o módulo no painel" precisa bastar: os recursos do módulo ligam
 * sozinhos e ele aparece no início e no menu, sem ninguém acessar o computador da loja.
 *
 * Só age sobre o que é NOVO (a lista do que já foi liberado fica em `settings`): o que o
 * lojista desligar depois continua desligado. Tirar o módulo no painel esquece o registro,
 * então ligar de novo volta a ativar tudo.
 */
export const RELEASED_MODULES_KEY = 'license.modulos_liberados';
export const RELEASED_FEATURES_KEY = 'license.recursos_liberados';

const log = createLogger('license');

function readList(key: string): string[] {
  try {
    const value: unknown = JSON.parse(settingsRepository.get(key) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  const next = JSON.stringify([...list].sort());
  if (settingsRepository.get(key) !== next) settingsRepository.set(key, next);
}

export function activateReleasedModules(entitled: string[] | null): void {
  try {
    // Sem lista no painel não houve ativação explícita: nada a ligar.
    if (entitled === null) return;
    const granted = new Set(entitled);
    const db = getSqlite();

    const knownModules = new Set(readList(RELEASED_MODULES_KEY));
    const visible = getVisibleModulesOverride();
    const newModules = entitled.filter((id) => !knownModules.has(id));
    if (visible && newModules.length) saveVisibleModules([...new Set([...visible, ...newModules])]);
    writeList(RELEASED_MODULES_KEY, entitled);

    // Controle por recurso (e não só por módulo): na subida do app a licença pode ser
    // revalidada antes de um módulo novo registrar os recursos dele.
    const rows = db
      .prepare('SELECT key, module, beta, enabled FROM capabilities WHERE deleted_at IS NULL')
      .all() as { key: string; module: string; beta: number; enabled: number }[];
    const known = new Set(readList(RELEASED_FEATURES_KEY));
    const enable = db.prepare(
      "UPDATE capabilities SET enabled = 1, updated_at = datetime('now'), uuid = ? WHERE key = ?",
    );
    const released: string[] = [];
    for (const cap of rows) {
      // Recurso em avaliação (beta) continua sendo escolha de quem usa.
      if (!granted.has(cap.module) || cap.beta === 1) continue;
      released.push(cap.key);
      if (known.has(cap.key) || cap.enabled === 1) continue;
      enable.run(stableUuid(`capability:${cap.key}`), cap.key);
      log.info(`recurso ativado pelo plano: ${cap.key}`);
    }
    writeList(RELEASED_FEATURES_KEY, released);
  } catch (e) {
    // Nunca pode derrubar o boot nem a validação da licença.
    log.error('não foi possível ativar os módulos liberados', e);
  }
}
