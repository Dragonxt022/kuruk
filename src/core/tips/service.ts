import { getSqlite } from '../database/connection';
import { hasCapability } from '../capabilities/service';
import { isModuleEntitled } from '../license/service';
import { stockControlEnabled } from '../config/stockControl';
import type { Tip, TipPack, TipSignal } from './types';
import coreTips from './content/core';
import store from './content/store';
import commercial from './content/commercial';
import finance from './content/finance';
import comandas from './content/comandas';
import foodservice from './content/foodservice';
import fiscal from './content/fiscal';
import nfe from './content/nfe';
import labels from './content/labels';
import dre from './content/dre';
import overview from './content/overview';
import maisdelivery from './content/maisdelivery';
import kurukpay from './content/kurukpay';
import condicional from './content/condicional';
import odonto from './content/odonto';

export const TIP_PACKS: TipPack[] = [
  coreTips, store, commercial, finance, comandas, foodservice, fiscal, nfe,
  labels, dre, overview, maisdelivery, kurukpay, condicional, odonto,
];

/** Depois de aparecer sozinha tantas vezes sem resposta, a dica deixa de insistir. */
export const MAX_AUTO_VIEWS = 3;

/** Telas de trabalho corrido: a dica nunca abre sozinha, só a lâmpada avisa. */
const TELAS_DISCRETAS = [
  '/app/store/pdv',
  '/app/foodservice/cozinha',
  '/app/comandas/mesas/:id',
  '/app/nfe/importar',
];

export function matchRoute(pattern: string, path: string): boolean {
  const re = new RegExp(`^${pattern.replace(/:id/g, '[^/]+')}$`);
  return re.test(path);
}

export function normalizePath(path: string): string {
  const semQuery = path.split(/[?#]/)[0];
  return semQuery.length > 1 ? semQuery.replace(/\/+$/, '') : '/';
}

const SEM = (tabela: string) => `SELECT 1 FROM ${tabela} WHERE deleted_at IS NULL LIMIT 1`;

const SIGNAL_SQL: Record<TipSignal, string> = {
  sem_produtos: SEM('products'),
  // Toda loja nasce com um cliente e um fornecedor padrão (commercial/defaults.ts): não contam.
  sem_clientes: "SELECT 1 FROM customers WHERE deleted_at IS NULL AND name <> 'Cliente à vista' LIMIT 1",
  sem_fornecedores: "SELECT 1 FROM suppliers WHERE deleted_at IS NULL AND name <> 'Fornecedor Padrão' LIMIT 1",
  sem_vendas: 'SELECT 1 FROM sales LIMIT 1',
  sem_mesas: SEM('store_tables'),
  sem_cozinha: SEM('kitchen_routing'),
  sem_pacientes: SEM('odonto_patients'),
  sem_profissionais: SEM('odonto_professionals'),
  caixa_fechado: "SELECT 1 FROM cash_registers WHERE status = 'aberto' AND deleted_at IS NULL LIMIT 1",
};

/** O sinal vale quando a consulta NÃO acha nada. Tabela ausente = não vale. */
export function signalActive(signal: TipSignal): boolean {
  try {
    return getSqlite().prepare(SIGNAL_SQL[signal]).get() === undefined;
  } catch {
    return false;
  }
}

export interface TipView {
  id: string;
  titulo: string;
  texto: string;
  link: { rotulo: string; href: string } | null;
  ocultada: boolean;
}

export interface TipsForPage {
  usuario: number;
  ligadas: boolean;
  discreta: boolean;
  /** Dica que pode abrir sozinha agora (no máximo uma por tela por dia). */
  auto: string | null;
  dicas: TipView[];
}

interface Viewer {
  id: number;
  permissions: Set<string>;
}

interface TipState {
  tip_id: string;
  views: number;
  dismissed: number;
  hoje: number;
}

function allowed(req: { permissao?: string; recurso?: string }, viewer: Viewer): boolean {
  if (req.permissao && !viewer.permissions.has(req.permissao)) return false;
  if (req.recurso && !hasCapability(req.recurso)) return false;
  return true;
}

/** Dicas que este usuário pode ver nesta tela, com as da situação atual na frente. */
export function visibleTips(path: string, viewer: Viewer): Tip[] {
  const rota = normalizePath(path);
  const estoque = stockControlEnabled();
  const oportunas: Tip[] = [];
  const gerais: Tip[] = [];
  for (const pack of TIP_PACKS) {
    const doSistema = pack.modulo === 'core' || pack.modulo === 'overview';
    const doPack = pack.dicas.filter((t) => matchRoute(t.rota, rota));
    if (!doPack.length) continue;
    if (!doSistema && !isModuleEntitled(pack.modulo)) continue;
    if (pack.recurso && !hasCapability(pack.recurso)) continue;
    for (const tip of doPack) {
      if (!allowed(tip, viewer) || (tip.estoque && !estoque)) continue;
      if (!tip.quando) gerais.push(tip);
      else if (signalActive(tip.quando)) oportunas.push(tip);
    }
  }
  return [...oportunas, ...gerais];
}

export function tipsEnabled(userId: number): boolean {
  const row = getSqlite()
    .prepare('SELECT enabled FROM user_tip_prefs WHERE user_id = ?')
    .get(userId) as { enabled: number } | undefined;
  return row ? row.enabled === 1 : true;
}

export function setTipsEnabled(userId: number, enabled: boolean): void {
  getSqlite()
    .prepare(
      `INSERT INTO user_tip_prefs (user_id, enabled) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled`,
    )
    .run(userId, enabled ? 1 : 0);
}

export function tipExists(id: string): boolean {
  return TIP_PACKS.some((p) => p.dicas.some((t) => t.id === id));
}

export function markSeen(userId: number, tipId: string): void {
  getSqlite()
    .prepare(
      `INSERT INTO user_tips (user_id, tip_id, views, last_seen_on)
       VALUES (?, ?, 1, date('now', 'localtime'))
       ON CONFLICT(user_id, tip_id) DO UPDATE SET
         views = views + 1, last_seen_on = excluded.last_seen_on`,
    )
    .run(userId, tipId);
}

export function dismissTip(userId: number, tipId: string): void {
  getSqlite()
    .prepare(
      `INSERT INTO user_tips (user_id, tip_id, dismissed) VALUES (?, ?, 1)
       ON CONFLICT(user_id, tip_id) DO UPDATE SET dismissed = 1`,
    )
    .run(userId, tipId);
}

/** "Ver todas de novo": esquece o histórico, mantém a preferência de ligado/desligado. */
export function resetTips(userId: number): void {
  getSqlite().prepare('DELETE FROM user_tips WHERE user_id = ?').run(userId);
}

export function tipsForPage(path: string, viewer: Viewer): TipsForPage {
  const rota = normalizePath(path);
  const tips = visibleTips(rota, viewer);
  const states = new Map(
    (getSqlite()
      .prepare(
        `SELECT tip_id, views, dismissed, COALESCE(last_seen_on = date('now', 'localtime'), 0) AS hoje
         FROM user_tips WHERE user_id = ?`,
      )
      .all(viewer.id) as TipState[]).map((s) => [s.tip_id, s]),
  );
  const ligadas = tipsEnabled(viewer.id);
  const discreta = TELAS_DISCRETAS.some((p) => matchRoute(p, rota));

  // Candidatas: nem ocultadas nem repetidas demais; as inéditas primeiro (sort estável
  // preserva a ordem "situação atual, depois a ordem escrita" entre as de mesmo número).
  const candidatas = tips
    .filter((t) => {
      const s = states.get(t.id);
      return !s || (!s.dismissed && s.views < MAX_AUTO_VIEWS);
    })
    .sort((a, b) => (states.get(a.id)?.views ?? 0) - (states.get(b.id)?.views ?? 0));
  const jaViuHoje = tips.some((t) => states.get(t.id)?.hoje);
  const auto = ligadas && !jaViuHoje ? (candidatas[0]?.id ?? null) : null;

  return {
    usuario: viewer.id,
    ligadas,
    discreta,
    auto,
    dicas: tips.map((t) => ({
      id: t.id,
      titulo: t.titulo,
      texto: t.texto,
      link: t.link && allowed(t.link, viewer) ? { rotulo: t.link.rotulo, href: t.link.href } : null,
      ocultada: states.get(t.id)?.dismissed === 1,
    })),
  };
}
