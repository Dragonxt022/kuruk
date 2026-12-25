import { createHash, createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { machineIdSync } from 'node-machine-id';
import { getSqlite } from '../database/connection';
import { getCloudServerUrl } from '../config/cloud';
import { settingsRepository } from '../repositories/SettingsRepository';
import { createLogger } from '../logger';
import { versaoInstalada } from '../updater';
import { withLegacyBrandHeaders } from '../http/brandHeaders';

const log = createLogger('license');
// ⚠ Ciclo consciente: `core/secrets` importa `machineId` daqui para derivar a chave do
// fallback de cifragem. Funciona porque nenhum dos dois lados usa o outro em tempo de
// CARGA — só dentro de funções, e aí os dois módulos já terminaram de inicializar. Se
// algum dia alguém precisar de `getSecret` no corpo deste arquivo (fora de função), o
// ciclo passa a devolver `undefined` e é preciso quebrá-lo de verdade.
import { getSecret, setSecret } from '../secrets/service';
import { setPlanFeatures, setPlanLabel, type PlanFeatures } from './plans';
import { activateReleasedModules } from './moduleActivation';

/**
 * Licenciamento (KURUK_PLANO.md §7): Machine ID + Empresa UUID + License Key.
 * Ativação online obrigatória na primeira vez (ver activationRoutes.ts); depois disso,
 * opera offline com tolerância configurável. Reforços contra uso indevido: trava de
 * máquina (machineId real, não hostname) e assinatura de integridade da linha local —
 * nenhum desses é à prova de engenharia reversa do binário Electron, são barreiras
 * contra adulteração casual (editar o SQLite na mão, copiar o banco pra outra máquina).
 *
 * O relógio continua sendo registrado em `time_watermark`, mas NÃO bloqueia mais: uma
 * instalação feita com a hora errada ou um ajuste manual/NTP do Windows é uma situação
 * comum, e travar o lojista por isso causava mais dano do que protegia.
 */

/**
 * `chave_recusada`: a validade local passou, mas o servidor já recusou a chave gravada aqui
 * (401 — chave trocada no painel, ou banco antigo restaurado com uma chave que não existe
 * mais). A data local é só a última que esta chave conseguiu baixar, então não prova que a
 * assinatura venceu: o lojista precisa informar a chave nova, não comprar outra licença.
 */
export type LicenseStatus = 'valida' | 'tolerancia' | 'expirada' | 'sem_licenca' | 'bloqueada' | 'chave_recusada';

/**
 * Situação da empresa no servidor, detectada na última tentativa de validação remota:
 *  - `empresa_removida`: a empresa não existe mais lá (excluída/desativada) — 404.
 *  - `credenciais_invalidas`: a chave não confere mais (trocada/rotacionada) — 401.
 *
 * Não bloqueia nada por si só: o Kuruk segue operando com a validade local (`valid_until`)
 * até vencer. Serve para explicar ao lojista por que o sync/telemetria pararam de funcionar.
 */
export type CloudIssue = 'empresa_removida' | 'credenciais_invalidas';

export interface LicenseInfo {
  status: LicenseStatus;
  machineId: string;
  companyUuid: string | null;
  plan: string | null;
  validUntil: string | null;
  lastValidatedAt: string | null;
  offlineGraceDays: number;
  /** Dias até o vencimento (negativo depois de vencer). */
  daysRemaining: number | null;
  /** Dias até o bloqueio efetivo (vencimento + tolerância). */
  daysUntilBlock: number | null;
  /** Data (YYYY-MM-DD) em que o Kuruk será bloqueado. */
  blockAt: string | null;
  supportPhone: string | null;
  supportEmail: string | null;
  message: string;
  cloudIssue: CloudIssue | null;
  cloudIssueSince: string | null;
  /** Caminho relativo do selo no cloud; null quando a nuvem não informou (usa o padrão local). */
  sealPath: string | null;
}

/** Versão atual do algoritmo de machineId — ver `reanchorMachineIdIfNeeded`. */
const MACHINE_ID_VERSION = 2;

/**
 * Não é segredo real (está no bundle do Electron, extraível com esforço) — é só um
 * "pepper" que impede que a assinatura de integridade seja recalculada por quem só
 * edita o SQLite na mão sem também descompilar o app.
 */
// Mantido com o valor antigo de propósito: mudar o pepper invalidaria a assinatura
// de integridade das licenças já ativadas. É um identificador de protocolo.
const INTEGRITY_PEPPER = 'kivo-license-integrity-v1-8f2c6a41';

/** Folga para diferença de fuso/NTP antes de reancorar o watermark de relógio. */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

let cachedMachineId: string | null = null;

function fallbackMachineIdPath(): string {
  const dbPath = process.env.KURUK_DB_PATH ?? path.resolve(process.cwd(), 'database', 'kuruk.db');
  return path.join(path.dirname(dbPath), 'machine-id.local');
}

/**
 * Último recurso se `node-machine-id` falhar (sandbox, permissão negada): um UUID
 * aleatório gerado uma vez e persistido ao lado do banco. Diferente do hash de
 * hostname/CPU antigo, pelo menos não é trivialmente forjável só trocando o hostname —
 * mas viaja junto se alguém copiar a pasta `database/` inteira.
 */
function fallbackMachineId(): string {
  const file = fallbackMachineIdPath();
  try {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  } catch {
    // segue e tenta gerar um novo
  }
  const id = randomUUID();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, id);
  } catch {
    // sem permissão de escrita: usa o valor só nesta execução (não trava o boot por isso)
  }
  return id;
}

/**
 * ID real da instalação (GUID nativo do SO via `node-machine-id`: MachineGuid do
 * registro no Windows, IOPlatformUUID no mac, /etc/machine-id no Linux) — estável
 * mesmo se o hostname mudar, ao contrário do hash de hostname/CPU usado antes.
 * `KURUK_MACHINE_ID` permite forçar um valor (testes com múltiplas "máquinas").
 */
export function machineId(): string {
  if (process.env.KURUK_MACHINE_ID) return process.env.KURUK_MACHINE_ID;
  if (cachedMachineId) return cachedMachineId;
  let raw: string;
  try {
    raw = machineIdSync();
  } catch {
    raw = fallbackMachineId();
  }
  cachedMachineId = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return cachedMachineId;
}

/**
 * `datetime('now')` do SQLite grava UTC como `YYYY-MM-DD HH:MM:SS` (sem `Z`/offset).
 * `new Date(...)` do V8 interpreta essa forma (sem `T`) como horário LOCAL, não UTC —
 * sem isso, `daysRemaining`/expiração ficam deslocados pelo fuso da máquina.
 */
function parseSqliteUtc(s: string): number {
  return new Date(`${s}Z`).getTime();
}

interface LicenseRow {
  id: number;
  machine_id: string;
  machine_id_version: number;
  company_uuid: string | null;
  license_key: string | null;
  plan: string | null;
  modules_json: string | null;
  valid_until: string | null;
  last_validated_at: string | null;
  offline_grace_days: number;
  support_phone: string | null;
  support_email: string | null;
  time_watermark: number | null;
  integrity_hmac: string | null;
  activated_at: string | null;
  device_revoked_at: string | null;
}

function getRow(): LicenseRow | undefined {
  return getSqlite().prepare('SELECT * FROM license LIMIT 1').get() as LicenseRow | undefined;
}

/** Garante que a linha da licença existe (criada no boot). */
export function ensureLicenseRow(): void {
  if (!getRow()) {
    getSqlite()
      .prepare('INSERT INTO license (machine_id, machine_id_version) VALUES (?, ?)')
      .run(machineId(), MACHINE_ID_VERSION);
  }
}

/**
 * Assinatura HMAC-SHA256 sobre os campos que não devem ser editáveis por fora do app,
 * com chave derivada da máquina atual — copiar a linha (ou o `.db` inteiro) pra outro
 * PC quebra a verificação lá, pois o `machineId()` recalculado é outro.
 */
function computeIntegrityHmac(row: Pick<LicenseRow, 'machine_id' | 'company_uuid' | 'license_key' | 'plan' | 'valid_until' | 'time_watermark'>): string {
  const key = createHash('sha256').update(`${machineId()}:${INTEGRITY_PEPPER}`).digest('hex');
  const payload = [row.machine_id, row.company_uuid ?? '', row.license_key ?? '', row.plan ?? '', row.valid_until ?? '', row.time_watermark ?? ''].join('|');
  return createHmac('sha256', key).update(payload).digest('hex');
}

/**
 * Re-batismo único: o algoritmo de `machineId()` mudou (hostname/CPU → GUID nativo do
 * SO). Sem isso, toda instalação já ativada antes desta atualização veria um "machine_id
 * diferente" no primeiro boot pós-atualização e cairia em `bloqueada` à toa. Roda uma
 * única vez por instalação (marcado por `machine_id_version`); não recalcula o HMAC
 * (fica NULL até a próxima validação/gravação legítima — linha legada nunca é tratada
 * como violação).
 */
function reanchorMachineIdIfNeeded(row: LicenseRow): void {
  if (row.machine_id_version >= MACHINE_ID_VERSION) return;
  const current = machineId();
  getSqlite()
    .prepare('UPDATE license SET machine_id = ?, machine_id_version = ? WHERE id = ?')
    .run(current, MACHINE_ID_VERSION, row.id);
  row.machine_id = current;
  row.machine_id_version = MACHINE_ID_VERSION;
}

/** Nunca deixa o watermark regredir; grava junto a assinatura de integridade recalculada. */
function bumpWatermark(row: LicenseRow, candidateMs: number): void {
  if (row.time_watermark != null && candidateMs <= row.time_watermark) return;
  setWatermark(row, candidateMs);
}

/**
 * Reancora o watermark no relógio atual. Serve para o caso legítimo de instalação com
 * hora adiantada/corrigida depois: o watermark antigo ficava no futuro e nunca mais
 * avançava. Só é chamado depois de a assinatura de integridade da linha ser conferida,
 * para não usar a reancoragem como forma de mascarar `valid_until` editado.
 */
function resetWatermark(row: LicenseRow, candidateMs: number): void {
  setWatermark(row, candidateMs);
}

/**
 * Depois de gravar dados novos da licença (validade, plano, chave), a assinatura PRECISA
 * ser recalculada — mesmo que o horário candidato não avance o watermark. Com
 * `bumpWatermark`, um relógio local alguns segundos à frente do servidor fazia o
 * `serverTime` ficar atrás do watermark, a assinatura antiga continuava gravada sobre a
 * validade nova e a licença renovada caía em `bloqueada`.
 */
function resealAfterWrite(row: LicenseRow, candidateMs: number): void {
  const next = row.time_watermark != null && row.time_watermark > candidateMs ? row.time_watermark : candidateMs;
  setWatermark(row, next);
}

function setWatermark(row: LicenseRow, candidateMs: number): void {
  const hmac = computeIntegrityHmac({ ...row, time_watermark: candidateMs });
  getSqlite()
    .prepare('UPDATE license SET time_watermark = ?, integrity_hmac = ? WHERE id = ?')
    .run(candidateMs, hmac, row.id);
  row.time_watermark = candidateMs;
  row.integrity_hmac = hmac;
}

export function setLicense(companyUuid: string, licenseKey: string, plan?: string, validUntil?: string): void {
  ensureLicenseRow();
  const now = Date.now();
  getSqlite()
    .prepare(
      `UPDATE license SET company_uuid = ?, license_key = ?, plan = COALESCE(?, plan),
       valid_until = COALESCE(?, valid_until), last_validated_at = datetime('now'),
       activated_at = COALESCE(activated_at, datetime('now')), updated_at = datetime('now')`,
    )
    .run(companyUuid, licenseKey, plan ?? null, validUntil ?? null);
  const row = getRow()!;
  resealAfterWrite(row, now);
}

/** Credenciais usadas pelo motor de sync (Fase 6a) para autenticar no cloud/. */
export function getLicenseCredentials(): { companyUuid: string | null; licenseKey: string | null } {
  const row = getRow();
  return { companyUuid: row?.company_uuid ?? null, licenseKey: row?.license_key ?? null };
}

/**
 * Chaves onde fica registrada a última resposta autoritativa do servidor sobre a empresa.
 * Em `settings` (e não numa coluna de `license`) porque é estado de aviso, não de licença:
 * some do backup de licença e não interfere na assinatura de integridade. Gravado só quando
 * o estado muda, para preservar o "desde" original.
 */
const SETTING_CLOUD_ISSUE = 'license.situacao_nuvem';
const SETTING_CLOUD_ISSUE_AT = 'license.situacao_nuvem_em';

function isCloudIssue(v: string | null): v is CloudIssue {
  return v === 'empresa_removida' || v === 'credenciais_invalidas';
}

export function getCloudIssue(): { issue: CloudIssue | null; since: string | null } {
  try {
    const raw = settingsRepository.get(SETTING_CLOUD_ISSUE);
    if (!isCloudIssue(raw)) return { issue: null, since: null };
    return { issue: raw, since: settingsRepository.get(SETTING_CLOUD_ISSUE_AT) };
  } catch {
    return { issue: null, since: null };
  }
}

/** `true` quando o servidor já recusou esta empresa (excluída ou chave alterada). */
export function hasCloudIssue(): boolean {
  return getCloudIssue().issue !== null;
}

function markCloudIssue(issue: CloudIssue): void {
  try {
    if (settingsRepository.get(SETTING_CLOUD_ISSUE) === issue) return;
    settingsRepository.set(SETTING_CLOUD_ISSUE, issue);
    settingsRepository.set(SETTING_CLOUD_ISSUE_AT, new Date().toISOString());
  } catch (e) {
    // Aviso é acessório: falha ao gravar não pode derrubar a validação da licença.
    log.error('não foi possível registrar a situação da empresa na nuvem', e);
  }
}

function clearCloudIssue(): void {
  try {
    if (settingsRepository.get(SETTING_CLOUD_ISSUE) == null) return;
    settingsRepository.set(SETTING_CLOUD_ISSUE, '');
    settingsRepository.set(SETTING_CLOUD_ISSUE_AT, '');
  } catch {
    // idem: silencioso de propósito
  }
}

/** `YYYY-MM-DD HH:MM:SS` (SQLite) → `DD/MM/YYYY` para exibir o prazo ao lojista. */
function formatDay(s: string | null): string | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
}

/** Explicação, em português claro, de por que a nuvem não atende mais esta instalação. */
function cloudIssueMessage(issue: CloudIssue, validUntil: string | null): string {
  const ate = formatDay(validUntil);
  const prazo = ate ? ` O Kuruk continua funcionando normalmente até ${ate}.` : '';
  if (issue === 'empresa_removida') {
    return `A empresa desta licença não existe mais no servidor (foi excluída ou desativada).${prazo} Contate o suporte para reativar.`;
  }
  return `A chave de licença não é mais aceita pelo servidor (pode ter sido alterada).${prazo} Contate o suporte.`;
}

/** Ativação obrigatória (primeira conexão): sem isso, o gate em server.ts bloqueia tudo. */
export function isActivated(): boolean {
  ensureLicenseRow();
  return !!getRow()?.activated_at;
}

/**
 * Módulos habilitados pelo plano contratado (Fase 6b). `null` = sem restrição
 * (fail-open): modo desenvolvimento (sem licença configurada) ou licença configurada
 * mas ainda sem nenhuma validação remota bem-sucedida (evita travar o primeiro boot).
 */
export function getEntitledModules(): string[] | null {
  const row = getRow();
  if (!row?.license_key || !row.company_uuid) return null;
  if (!row.modules_json) return null;
  return JSON.parse(row.modules_json) as string[];
}

export function isModuleEntitled(moduleId: string): boolean {
  const modules = getEntitledModules();
  return modules === null || modules.includes(moduleId);
}

export interface CloudCompanyProfile {
  name: string | null;
  legalName: string | null;
  document: string | null;
  stateRegistration: string | null;
  email: string | null;
  phone: string | null;
  zip: string | null;
  street: string | null;
  number: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
}

interface CloudValidateResponse {
  plan: string | null;
  /** Nome comercial do plano (tela de licença); ausente em cloud antigo. */
  planLabel?: string | null;
  /**
   * Funcionalidades do plano por chave (nuvem, Kuruk Web, QR mesa), da tabela `plans`
   * do cloud. Ausente em cloud antigo: `storePlanFeatures` preserva o que já havia.
   */
  planFeatures?: Record<string, PlanFeatures> | null;
  /** Caminho relativo do selo no cloud; ausente em cloud antigo. */
  planSealPath?: string | null;
  modules: string[] | null;
  validUntil: string | null;
  supportPhone: string | null;
  supportEmail: string | null;
  /** Versão mínima exigida pelo suporte (painel). */
  licensedVersion?: string | null;
  /** Segredo do resgate de senha desta empresa — ver `storeRecoverySecret`. */
  recoverySecret?: string | null;
  company?: CloudCompanyProfile | null;
  serverTime?: string;
}

/**
 * Chave do segredo de resgate no cofre local (`core/secrets`), e não numa coluna da
 * tabela `license`: o backup copia o SQLite inteiro e o envia para a nuvem, e o motor de
 * sync espelha tabelas. Um segredo que destrava a troca de senha desta instalação não
 * pode viajar em nenhum dos dois — o cofre é justamente o lugar fora dos dois caminhos.
 */
export const RECOVERY_SECRET_KEY = 'recovery.secret';

/**
 * Versão mínima exigida pelo suporte, baixada em toda validação (painel → /license/validate).
 * Vazia = sem exigência. A tela de Atualização compara com a versão instalada.
 */
export const LICENSED_VERSION_KEY = 'license.versao_exigida';

function storeLicensedVersion(v: string | null | undefined): void {
  try {
    const next = (v ?? '').trim();
    if ((settingsRepository.get(LICENSED_VERSION_KEY) ?? '') === next) return;
    settingsRepository.set(LICENSED_VERSION_KEY, next);
  } catch (e) {
    // Nunca pode derrubar a validação da licença — só deixa a tela sem a versão exigida.
    log.error('não foi possível guardar a versão exigida', e);
  }
}

/**
 * Caminho do selo do plano no cloud (ex.: `/planos/selos/ouro-abc123.jpg`). Fica em
 * `settings` para a tela de licença funcionar offline com o último selo conhecido; a
 * imagem em si é servida pelo proxy local `/api/license/seal`.
 */
export const PLAN_SEAL_PATH_KEY = 'license.plan_seal_path';

let cachedPlanSealPath: string | null | undefined;

function planSealPath(): string | null {
  if (cachedPlanSealPath === undefined) {
    try {
      cachedPlanSealPath = (settingsRepository.get(PLAN_SEAL_PATH_KEY) ?? '').trim() || null;
    } catch {
      cachedPlanSealPath = null;
    }
  }
  return cachedPlanSealPath;
}

/**
 * `undefined` = nuvem antiga que não manda o campo: preserva o selo atual em vez de
 * apagar. `null` = a nuvem respondeu que o plano não tem selo (trial ou removido).
 */
function storePlanSealPath(v: string | null | undefined): void {
  if (v === undefined) return;
  const next = (v ?? '').trim() || null;
  cachedPlanSealPath = next;
  try {
    settingsRepository.set(PLAN_SEAL_PATH_KEY, next ?? '');
  } catch (e) {
    log.error('não foi possível guardar o selo do plano', e);
  }
}

/**
 * Guarda o segredo que a nuvem mandou, se mandou. Idempotente e silencioso de propósito:
 * roda em toda revalidação, e uma nuvem antiga (sem o campo) apenas não muda nada em vez
 * de apagar o segredo que a instalação já tinha.
 */
function storeRecoverySecret(secret: string | null | undefined): void {
  if (!secret) return;
  try {
    if (getSecret(RECOVERY_SECRET_KEY) === secret) return;
    setSecret(RECOVERY_SECRET_KEY, secret);
  } catch (e) {
    // Cofre indisponível (permissão de escrita, safeStorage fora do ar) não pode derrubar
    // a validação da licença — sem o segredo o resgate fica indisponível, só isso.
    log.error('não foi possível guardar o segredo de resgate:', e);
  }
}

/**
 * Junta rua, número, complemento, bairro, cidade e UF numa linha só — é o formato que o
 * cupom (`empresa.endereco`) espera. Partes vazias somem sem deixar vírgula solta.
 */
export function composeAddress(c: CloudCompanyProfile): string {
  const linha1 = [c.street, c.number].filter((s) => s && s.trim()).join(', ');
  const cidadeUf = [c.city, c.state].filter((s) => s && s.trim()).join(' — ');
  return [linha1, c.complement, c.district, cidadeUf, c.zip]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * Preenche as configurações da empresa no Kuruk local a partir do perfil cadastrado no
 * cloud — SÓ os campos que ainda estão vazios, pra nunca sobrescrever o que o lojista
 * editou à mão. Chamado na ativação (e nas revalidações, de forma idempotente).
 */
export function applyCompanyProfile(c: CloudCompanyProfile | null | undefined): void {
  if (!c) return;
  const fillIfEmpty = (key: string, value: string | null | undefined): void => {
    const v = (value ?? '').trim();
    if (!v) return;
    const current = settingsRepository.get(key);
    if (current == null || current.trim() === '') settingsRepository.set(key, v);
  };
  fillIfEmpty('empresa.nome', c.name);
  fillIfEmpty('empresa.razao_social', c.legalName);
  fillIfEmpty('empresa.documento', c.document);
  fillIfEmpty('empresa.ie', c.stateRegistration);
  fillIfEmpty('empresa.email', c.email);
  fillIfEmpty('empresa.telefone', c.phone);
  fillIfEmpty('empresa.cep', c.zip);
  fillIfEmpty('empresa.rua', c.street);
  fillIfEmpty('empresa.numero', c.number);
  fillIfEmpty('empresa.complemento', c.complement);
  fillIfEmpty('empresa.bairro', c.district);
  fillIfEmpty('empresa.cidade', c.city);
  fillIfEmpty('empresa.uf', c.state);
  // Linha única usada no cabeçalho do cupom.
  fillIfEmpty('empresa.endereco', composeAddress(c));
}

type ActivateResult =
  | { ok: true; info: LicenseInfo }
  | { ok: false; error: string; reason: 'offline' | 'invalid_credentials' | 'device_limit_exceeded' | 'device_revoked' | 'not_configured' };

/**
 * Ativação inicial (tela obrigatória, `activationRoutes.ts`): ao contrário de
 * `refreshLicenseFromCloud`, NÃO engole erro — a primeira conexão precisa mesmo
 * acontecer, então quem chama precisa saber exatamente por que falhou.
 */
type TrialResult =
  | { ok: true; info: LicenseInfo }
  | { ok: false; error: string; reason: 'offline' | 'already_used' | 'not_configured' };

/**
 * Solicita um teste grátis de 15 dias no servidor. O servidor verifica se esta máquina
 * já utilizou o teste (via `trial_registry`) e, se não, cria uma empresa trial e retorna
 * as credenciais. O usuário não precisa digitar nada — a ativação é automática.
 */
export async function requestTrial(contactName: string, phone: string): Promise<TrialResult> {
  const url = getCloudServerUrl();
  if (!url) return { ok: false, error: 'Servidor de licenciamento não configurado.', reason: 'not_configured' };

  let res: Response;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/api/license/request-trial`, {
      method: 'POST',
      headers: withLegacyBrandHeaders({
        'Content-Type': 'application/json',
        'X-Kuruk-Machine-Id': machineId(),
        // A nuvem usa este header para saber que o cliente é novo e exigir nome/celular.
        'X-Kuruk-App-Version': versaoInstalada(),
      }),
      body: JSON.stringify({ contactName: contactName.trim(), phone: phone.trim() }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: 'Sem conexão com a internet. Conecte-se para ativar.', reason: 'offline' };
  }

  if (res.status === 409) {
    return { ok: false, error: 'Esta máquina já utilizou o período de teste gratuito.', reason: 'already_used' };
  }
  if (!res.ok) return { ok: false, error: `Falha ao solicitar teste (HTTP ${res.status}).`, reason: 'offline' };

  const body = (await res.json()) as {
    companyUuid: string; licenseKey: string; plan: string; validUntil: string;
    supportPhone?: string; supportEmail?: string; recoverySecret?: string; serverTime?: string;
  };

  // Guardado para a tela "Crie seu acesso" não perguntar o nome de novo.
  settingsRepository.set('onboarding.contact_name', contactName.trim());
  storeRecoverySecret(body.recoverySecret);
  ensureLicenseRow();
  getSqlite()
    .prepare(
      `UPDATE license SET company_uuid = ?, license_key = ?, plan = ?, valid_until = ?,
       support_phone = ?, support_email = ?, machine_id = ?, machine_id_version = ?,
       last_validated_at = datetime('now'), activated_at = datetime('now'), updated_at = datetime('now')`,
    )
    .run(
      body.companyUuid, body.licenseKey, body.plan, body.validUntil,
      body.supportPhone ?? null, body.supportEmail ?? null,
      machineId(), MACHINE_ID_VERSION,
    );
  const row = getRow()!;
  resealAfterWrite(row, body.serverTime ? new Date(body.serverTime).getTime() : Date.now());

  return { ok: true, info: validateLicense() };
}

/**
 * Descobre o UUID da empresa a partir da chave de licença, para a tela de ativação pedir só
 * a chave. O UUID nunca foi um segredo — era só o endereço onde conferir a chave —, então
 * digitá-lo à mão só criava erro de transcrição na hora da venda.
 *
 * Devolve `null` quando a nuvem não sabe responder (chave desconhecida, servidor antigo sem
 * a rota, sem internet): quem chama cai de volta no par UUID + chave informado à mão.
 */
async function resolveCompanyUuid(url: string, licenseKey: string): Promise<string | null> {
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/api/license/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { companyUuid?: string };
    return body.companyUuid ?? null;
  } catch {
    return null;
  }
}

/**
 * UUID da empresa para uma troca de chave, sem o lojista digitar: pergunta à nuvem de quem
 * é a chave e, sem resposta, mantém a empresa que esta instalação já conhece.
 */
export async function companyUuidForKey(licenseKey: string): Promise<string | null> {
  const url = getCloudServerUrl();
  const found = url ? await resolveCompanyUuid(url, licenseKey) : null;
  return found ?? getLicenseCredentials().companyUuid;
}

/** Cabeçalhos do /license/validate — inclui a versão instalada (tela de versões do painel). */
function validateHeaders(companyUuid: string, licenseKey: string): Record<string, string> {
  return withLegacyBrandHeaders({
    'X-Kuruk-Company': companyUuid,
    'X-Kuruk-License-Key': licenseKey,
    'X-Kuruk-Machine-Id': machineId(),
    'X-Kuruk-App-Version': versaoInstalada(),
  });
}

export async function activateLicense(companyUuid: string | null, licenseKey: string): Promise<ActivateResult> {
  const url = getCloudServerUrl();
  if (!url) return { ok: false, error: 'Servidor de licenciamento não configurado.', reason: 'not_configured' };

  if (!companyUuid) {
    companyUuid = await resolveCompanyUuid(url, licenseKey);
    if (!companyUuid) {
      return {
        ok: false,
        reason: 'invalid_credentials',
        error: 'Chave de licença não encontrada. Confira a chave ou informe o UUID da empresa manualmente.',
      };
    }
  }

  let res: Response;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/api/license/validate`, {
      headers: validateHeaders(companyUuid, licenseKey),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: 'Sem conexão com a internet. Conecte-se para ativar.', reason: 'offline' };
  }

  if (res.status === 404) {
    return {
      ok: false,
      error: 'Empresa não encontrada no servidor (foi excluída ou desativada). Confira os dados ou contate o suporte.',
      reason: 'invalid_credentials',
    };
  }
  if (res.status === 401) return { ok: false, error: 'Empresa ou chave de licença inválidas.', reason: 'invalid_credentials' };
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const reason = body.error === 'device_revoked' ? 'device_revoked' : 'device_limit_exceeded';
    return {
      ok: false,
      reason,
      error:
        reason === 'device_revoked'
          ? 'Este dispositivo foi desativado para esta licença. Contate o suporte.'
          : 'Limite de dispositivos desta licença atingido. Contate o suporte para liberar mais um.',
    };
  }
  if (!res.ok) return { ok: false, error: `Falha ao validar (HTTP ${res.status}).`, reason: 'offline' };

  const body = (await res.json()) as CloudValidateResponse;
  storeLicensedVersion(body.licensedVersion);
  setPlanFeatures(body.planFeatures);
  setPlanLabel(body.plan, body.planLabel);
  storePlanSealPath(body.planSealPath);
  clearCloudIssue();
  ensureLicenseRow();
  getSqlite()
    .prepare(
      `UPDATE license SET company_uuid = ?, license_key = ?, plan = ?, modules_json = ?, valid_until = ?,
       support_phone = ?, support_email = ?, machine_id = ?, machine_id_version = ?,
       last_validated_at = datetime('now'), activated_at = datetime('now'), updated_at = datetime('now')`,
    )
    .run(
      companyUuid,
      licenseKey,
      body.plan,
      body.modules != null ? JSON.stringify(body.modules) : null,
      body.validUntil,
      body.supportPhone ?? null,
      body.supportEmail ?? null,
      machineId(),
      MACHINE_ID_VERSION,
    );
  const row = getRow()!;
  resealAfterWrite(row, body.serverTime ? new Date(body.serverTime).getTime() : Date.now());
  applyCompanyProfile(body.company);
  storeRecoverySecret(body.recoverySecret);
  activateReleasedModules(getEntitledModules());
  return { ok: true, info: validateLicense() };
}

/**
 * Validação remota periódica: confirma plano/módulos/validade contra o cloud/ e
 * atualiza o cache local. Nunca lança — falha de rede mantém o último estado
 * conhecido (tolerância offline). Também é quem "cura" divergência de machine_id
 * (reinstalação no mesmo hardware) e alimenta o watermark de relógio com o horário
 * do servidor.
 */
export async function refreshLicenseFromCloud(): Promise<void> {
  const { companyUuid, licenseKey } = getLicenseCredentials();
  const url = getCloudServerUrl();
  if (!companyUuid || !licenseKey || !url) return;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/api/license/validate`, {
      headers: validateHeaders(companyUuid, licenseKey),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      // 403 device_revoked é um sinal AUTORITATIVO do cloud (o suporte removeu este
      // dispositivo), diferente de rede fora do ar/timeout/5xx — esses últimos mantêm
      // o cache local como estava (tolerância offline); a revogação precisa travar de
      // fato, senão a máquina antiga nunca percebe que perdeu a vaga.
      if (res.status === 403) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (body.error === 'device_revoked') {
          ensureLicenseRow();
          getSqlite().prepare("UPDATE license SET device_revoked_at = datetime('now'), updated_at = datetime('now')").run();
        }
        return;
      }
      // 404/401 também são autoritativos: a empresa não existe mais ou a chave mudou.
      // Marca a situação para a tela explicar — mas NÃO mexe em `valid_until`, para o
      // Kuruk continuar operando (offline) até a validade local vencer.
      if (res.status === 404) {
        markCloudIssue('empresa_removida');
        return;
      }
      if (res.status === 401) {
        markCloudIssue('credenciais_invalidas');
        return;
      }
      return;
    }
    const body = (await res.json()) as CloudValidateResponse;
    storeLicensedVersion(body.licensedVersion);
    setPlanFeatures(body.planFeatures);
    setPlanLabel(body.plan, body.planLabel);
    storePlanSealPath(body.planSealPath);
    clearCloudIssue();
    ensureLicenseRow();
    getSqlite()
      .prepare(
        `UPDATE license SET plan = ?, modules_json = ?, valid_until = ?, support_phone = ?, support_email = ?,
         machine_id = ?, machine_id_version = ?, device_revoked_at = NULL,
         last_validated_at = datetime('now'), updated_at = datetime('now')`,
      )
      // `modules: null` do cloud = sem restrição configurada ainda (fail-open) — grava
      // NULL local, não '[]' (que bloquearia tudo em isModuleEntitled).
      .run(
        body.plan,
        body.modules != null ? JSON.stringify(body.modules) : null,
        body.validUntil,
        body.supportPhone ?? null,
        body.supportEmail ?? null,
        machineId(),
        MACHINE_ID_VERSION,
      );
    const row = getRow()!;
    resealAfterWrite(row, body.serverTime ? new Date(body.serverTime).getTime() : Date.now());
    applyCompanyProfile(body.company);
    storeRecoverySecret(body.recoverySecret);
    activateReleasedModules(getEntitledModules());
  } catch {
    // offline ou cloud fora do ar: mantém o cache local, não interrompe o sync.
  }
}

/** Validação local no boot/requests. Nunca trava por rede: só informa o status. */
export function validateLicense(): LicenseInfo {
  ensureLicenseRow();
  const row = getRow()!;
  reanchorMachineIdIfNeeded(row);

  // A tolerância conta a partir do FIM DA ASSINATURA (`valid_until`), não da última
  // validação online: senão o prazo deslizava a cada sync e a licença vencida nunca
  // bloqueava (o `last_validated_at` era renovado sempre).
  const now = Date.now();
  const DAY_MS = 86_400_000;
  const validUntilMs = row.valid_until ? parseSqliteUtc(row.valid_until) : null;
  const blockAtMs = validUntilMs != null ? validUntilMs + row.offline_grace_days * DAY_MS : null;
  const daysRemaining = validUntilMs != null ? Math.ceil((validUntilMs - now) / DAY_MS) : null;
  const daysUntilBlock = blockAtMs != null ? Math.ceil((blockAtMs - now) / DAY_MS) : null;
  const blockAt = blockAtMs != null ? new Date(blockAtMs).toISOString().slice(0, 10) : null;
  const { issue: cloudIssue, since: cloudIssueSince } = getCloudIssue();
  const base = {
    machineId: row.machine_id,
    companyUuid: row.company_uuid,
    plan: row.plan,
    validUntil: row.valid_until,
    lastValidatedAt: row.last_validated_at,
    offlineGraceDays: row.offline_grace_days,
    daysRemaining,
    daysUntilBlock,
    blockAt,
    supportPhone: row.support_phone,
    supportEmail: row.support_email,
    cloudIssue,
    cloudIssueSince,
    sealPath: planSealPath(),
  };

  if (!row.license_key || !row.company_uuid) {
    return { ...base, status: 'sem_licenca', message: 'Instalação sem licença configurada (modo desenvolvimento).' };
  }

  if (row.device_revoked_at) {
    return {
      ...base,
      status: 'bloqueada',
      message: 'Este dispositivo foi desativado para esta licença pelo suporte. Contate o suporte para liberar novamente.',
    };
  }

  // Integridade e máquina continuam bloqueando. O relógio, não: primeiro conferimos a
  // assinatura (para a reancoragem abaixo não mascarar `valid_until` editado) e depois
  // apenas registramos/realinhamos o watermark.
  const hmacInvalid = row.integrity_hmac != null && row.integrity_hmac !== computeIntegrityHmac(row);
  const machineMismatch = row.machine_id !== machineId();

  if (hmacInvalid || machineMismatch) {
    return {
      ...base,
      status: 'bloqueada',
      message: 'Detectamos uma inconsistência nesta instalação (integridade dos dados ou dispositivo). Conecte-se à internet para revalidar.',
    };
  }

  // Hora do sistema atrás do watermark não é fraude por si só: instalação com relógio
  // adiantado, ajuste manual ou correção de NTP são comuns. Reancora no horário atual em
  // vez de bloquear; nos demais casos mantém o watermark avançando normalmente.
  const clockBehindWatermark = row.time_watermark != null && now < row.time_watermark - CLOCK_TOLERANCE_MS;
  if (clockBehindWatermark) resetWatermark(row, now);
  else bumpWatermark(row, now);

  if (validUntilMs != null && validUntilMs < now) {
    // Ainda dentro da tolerância pós-vencimento: opera, mas com contagem regressiva até o bloqueio.
    if (blockAtMs != null && blockAtMs > now) {
      const d = Math.max(1, daysUntilBlock ?? 0);
      const prazo = `o Kuruk será bloqueado em ${d} dia${d === 1 ? '' : 's'}`;
      return {
        ...base,
        status: 'tolerancia',
        message: cloudIssue === 'credenciais_invalidas'
          ? `A chave de licença desta instalação não é mais aceita pelo servidor — ${prazo}. Informe a chave nova em Configurações → Licença.`
          : `Licença vencida — ${prazo}. Renove para não parar.`,
      };
    }
    if (cloudIssue === 'credenciais_invalidas') {
      return {
        ...base,
        status: 'chave_recusada',
        message: 'A chave de licença gravada nesta instalação não é mais aceita pelo servidor (foi trocada). Informe a chave nova em Configurações → Licença — não é preciso comprar outra licença.',
      };
    }
    return { ...base, status: 'expirada', message: 'Licença expirada. Renove para continuar usando o Kuruk.' };
  }

  return {
    ...base,
    status: 'valida',
    message: cloudIssue ? cloudIssueMessage(cloudIssue, row.valid_until) : 'Licença válida.',
  };
}
