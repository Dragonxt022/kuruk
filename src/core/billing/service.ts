import { getLicenseCredentials } from '../license/service';
import { getCloudServerUrl } from '../config/cloud';
import { withLegacyBrandHeaders } from '../http/brandHeaders';

export interface CloudCharge {
  id: number;
  description: string;
  instructions: string | null;
  amount_cents: number;
  due_date: string;
  status: 'pendente' | 'paga' | 'cancelada';
  paid_at: string | null;
  created_at: string;
  /** Página pública de pagamento (/pagar/<token>) — presente quando o gateway já gerou algo. */
  public_url?: string | null;
  /** Forma escolhida no gateway: pix | boleto | card. */
  mp_method?: string | null;
  mp_status?: string | null;
  mp_status_detail?: string | null;
  /** Pix copia e cola e imagem do QR (base64) devolvidos pelo Mercado Pago. */
  mp_qr_code?: string | null;
  mp_qr_code_base64?: string | null;
  mp_ticket_url?: string | null;
  mp_init_point?: string | null;
}

const ALERT_WINDOW_MS = 3 * 24 * 3600e3;

/**
 * Histórico de cobranças manuais (KURUK_PLANO.md §9) lido direto do cloud/ — nunca
 * espelhado localmente (sem risco de ficar desatualizado quanto a status de
 * pagamento). Offline ou sem licença configurada: lista vazia, nunca lança.
 */
export async function fetchCloudCharges(): Promise<CloudCharge[]> {
  const { companyUuid, licenseKey } = getLicenseCredentials();
  const url = getCloudServerUrl();
  if (!companyUuid || !licenseKey || !url) return [];
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/api/billing/charges`, {
      headers: withLegacyBrandHeaders({ 'X-Kuruk-Company': companyUuid, 'X-Kuruk-License-Key': licenseKey }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    return (await res.json()) as CloudCharge[];
  } catch {
    return [];
  }
}

/** Cobranças pendentes vencendo em até 3 dias (ou já vencidas) — alerta global do nav. */
export async function fetchUrgentCharges(): Promise<CloudCharge[]> {
  const charges = await fetchCloudCharges();
  const now = Date.now();
  return charges.filter((c) => c.status === 'pendente' && new Date(c.due_date).getTime() - now <= ALERT_WINDOW_MS);
}

// ─────────────────────────── Pagamento pelo gateway ───────────────────────────

export type ChargeMethod = 'pix' | 'boleto' | 'card';

/**
 * O que o cloud devolve ao gerar o pagamento: QR do Pix (código e imagem), link do boleto
 * e link do Checkout Pro (cartão). O app NUNCA fala com o Mercado Pago — só com o cloud,
 * autenticado pela licença da empresa.
 */
export interface ChargePayment {
  /** true quando já existia pagamento gerado para esta cobrança (o QR do Pix não muda). */
  jaGerado?: boolean;
  /** Página pública (/pagar/<token>) — link para mandar ao cliente por WhatsApp. */
  public_url: string | null;
  mp_method: string | null;
  mp_qr_code: string | null;
  mp_qr_code_base64: string | null;
  mp_ticket_url: string | null;
  mp_init_point: string | null;
  mp_status?: string | null;
}

export interface ChargeStatus {
  status: CloudCharge['status'];
  mp_status?: string | null;
  mp_status_detail?: string | null;
  paid_at?: string | null;
  /** true quando ESTA consulta baixou a cobrança (o pagamento foi aprovado agora). */
  settled_now?: boolean;
  extended_days?: number;
  valid_until?: string | null;
  error?: string;
}

export type BillingResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Credenciais da licença + URL do cloud, como em /api/sync e /api/backup. */
function cloudBase(): { url: string; headers: Record<string, string> } | null {
  const { companyUuid, licenseKey } = getLicenseCredentials();
  const url = getCloudServerUrl();
  if (!companyUuid || !licenseKey || !url) return null;
  return {
    url: url.replace(/\/$/, ''),
    headers: withLegacyBrandHeaders({ 'X-Kuruk-Company': companyUuid, 'X-Kuruk-License-Key': licenseKey }),
  };
}

/**
 * Chamada autenticada às rotas de cobrança do cloud. Timeout generoso de propósito: gerar
 * Pix/boleto envolve o Mercado Pago responder, e o botão da tela fica esperando.
 */
export async function cloudFetch<T>(path: string, init: RequestInit = {}): Promise<BillingResult<T>> {
  const cred = cloudBase();
  if (!cred) {
    return { ok: false, error: 'Esta instalação não está ligada a uma licença da nuvem.' };
  }
  try {
    const res = await fetch(`${cred.url}${path}`, {
      ...init,
      headers: { ...cred.headers, ...(init.headers ?? {}) },
      signal: init.signal ?? AbortSignal.timeout(20000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, error: String(body.error ?? `A nuvem respondeu ${res.status}.`) };
    }
    return { ok: true, data: body as T };
  } catch (e) {
    const msg = (e as Error).name === 'TimeoutError'
      ? 'A nuvem demorou para responder. Tente de novo.'
      : `Sem resposta da nuvem: ${(e as Error).message}`;
    return { ok: false, error: msg };
  }
}

/** Gera (ou reaproveita) o pagamento da cobrança: Pix, boleto ou link de cartão. */
export function createChargePayment(chargeId: number, method: ChargeMethod, payerEmail?: string): Promise<BillingResult<ChargePayment>> {
  return cloudFetch<ChargePayment>(`/api/billing/charges/${chargeId}/gateway`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, payerEmail: payerEmail || undefined }),
  });
}

/**
 * "Já pagou?" — reconfere no Mercado Pago e, se aprovado, baixa a cobrança e estende a
 * validade na hora (sem depender do webhook ter chegado).
 */
export function fetchChargeStatus(chargeId: number): Promise<BillingResult<ChargeStatus>> {
  return cloudFetch<ChargeStatus>(`/api/billing/charges/${chargeId}/status`);
}

/** Cancela uma cobrança pendente (usado para limpar tentativas duplicadas do histórico). */
export function cancelCloudCharge(chargeId: number): Promise<BillingResult<{ ok: true }>> {
  return cloudFetch<{ ok: true }>(`/api/billing/charges/${chargeId}/cancel`, { method: 'POST' });
}

// ───────────────────────── Autoatendimento da assinatura ─────────────────────────

export interface CommercialPlan {
  key: 'prata' | 'ouro' | 'diamante';
  label: string;
  priceCents: number;
  /** Preço de tabela (sem promoção). */
  basePriceCents?: number;
  originalPriceCents?: number;
  promoPriceCents?: number | null;
  promoLabel?: string | null;
  promoUntil?: string | null;
  promoted?: boolean;
  extendsDays: number;
  maxDevices: number;
  description: string;
}

export interface CloudSubscription {
  id: number;
  status: 'pendente' | 'autorizada' | 'pausada' | 'cancelada' | 'encerrada' | 'erro';
  planKey: string | null;
  amountCents: number;
  extendsDays: number;
  frequency: number;
  frequencyType: 'days' | 'months';
  payerEmail: string | null;
  initPoint: string | null;
  nextPaymentDate: string | null;
  lastPaymentAt: string | null;
  lastError: string | null;
  publicUrl: string | null;
}

export interface SubscriptionOverview {
  company: { name: string | null; email: string | null; plan: string | null; validUntil: string | null } | null;
  /** Ambiente do Mercado Pago configurado na nuvem e e-mail padrão do pagador. */
  gateway: {
    configured: boolean;
    environment: 'teste' | 'producao' | 'desconhecido';
    accountEmail: string | null;
    accountNickname: string | null;
    payerEmail: string;
  } | null;
  retention: { available: boolean; accepted: boolean; decidedAt: string | null } | null;
  plans: CommercialPlan[];
  subscription: CloudSubscription | null;
}

/** Lê a assinatura da empresa. `sync` relê no Mercado Pago antes de responder. */
export function fetchCloudSubscription(sync = false): Promise<BillingResult<SubscriptionOverview>> {
  return cloudFetch<SubscriptionOverview>(`/api/billing/subscription${sync ? '?sync=1' : ''}`);
}

export interface CreatedSubscription {
  subscription: CloudSubscription;
  initPoint: string | null;
  publicUrl: string | null;
}

export function createCloudSubscription(planKey: string, payerEmail: string): Promise<BillingResult<CreatedSubscription>> {
  return cloudFetch<CreatedSubscription>('/api/billing/subscription', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ planKey, payerEmail }),
  });
}

export interface UpfrontPurchase {
  charge: CloudCharge | null;
  plan: string;
  originalAmountCents: number;
  amountCents: number;
  discountPct: number;
  discountCents: number;
}

/** Compra à vista do plano: cria a cobrança e deixa o app gerar Pix/boleto/cartão. */
export function createUpfrontPlan(planKey: string, payerEmail: string): Promise<BillingResult<UpfrontPurchase>> {
  return cloudFetch<UpfrontPurchase>('/api/billing/upfront', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ planKey, payerEmail }),
  });
}

export interface CancelSubscriptionResult {
  ok: boolean;
  message: string;
  accessUntil: string | null;
}

export function cancelCloudSubscription(): Promise<BillingResult<CancelSubscriptionResult>> {
  return cloudFetch<CancelSubscriptionResult>('/api/billing/subscription/cancel', { method: 'POST' });
}

export interface RetentionResult {
  ok: boolean;
  validUntil?: string | null;
  accessUntil?: string | null;
  message?: string;
}

/** Oferta de retenção: cancela a assinatura (se houver) e estende a licença em 30 dias. */
export function acceptRetentionOffer(): Promise<BillingResult<RetentionResult>> {
  return cloudFetch<RetentionResult>('/api/billing/retention/accept', { method: 'POST' });
}

/** Recusa registrada; não estende nada, mas também cancela cobranças futuras. */
export function declineRetentionOffer(): Promise<BillingResult<RetentionResult>> {
  return cloudFetch<RetentionResult>('/api/billing/retention/decline', { method: 'POST' });
}
