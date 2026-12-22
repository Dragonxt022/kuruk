/**
 * Cliente da Focus NFe na nuvem: só o que precisa do token MASTER (cadastrar lojas).
 *
 * A emissão das notas não passa por aqui — cada loja emite direto da máquina dela, com o
 * token que só vale para o CNPJ dela. O master controla a conta inteira e nunca sai do servidor.
 */
const TIMEOUT_MS = 30_000;

export type FocusResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export interface FocusCompany {
  id: number;
  cnpj?: string;
  token_producao?: string;
  token_homologacao?: string;
}

function masterToken(): string {
  return String(process.env.FOCUS_NFE_MASTER_TOKEN ?? '').trim();
}

export function focusConfigured(): boolean {
  return masterToken().length > 0;
}

/** Trava geral: enquanto não for ligada no servidor, nenhuma loja recebe token de produção. */
export function focusProductionEnabled(): boolean {
  return process.env.FOCUS_NFE_PRODUCAO === '1';
}

function baseUrl(env: 'producao' | 'homologacao'): string {
  const fallback =
    env === 'producao' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br';
  return (process.env.FOCUS_NFE_API_BASE || fallback).replace(/\/+$/, '');
}

function errorText(body: Record<string, unknown>, status: number): string {
  const erros = Array.isArray(body.erros) ? (body.erros as { mensagem?: string }[]) : [];
  const detail = erros.map((e) => e.mensagem).filter(Boolean).join(' ');
  return detail || String(body.mensagem ?? `A Focus NFe respondeu ${status}.`);
}

async function call<T>(
  env: 'producao' | 'homologacao',
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<FocusResult<T>> {
  try {
    const res = await fetch(`${baseUrl(env)}/v2${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, status: res.status, error: errorText(json, res.status) };
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, status: 503, error: 'A Focus NFe não respondeu. Tente de novo em instantes.' };
  }
}

/** O cadastro de empresas vive só no servidor de produção da Focus; não emite nada. */
export function createCompany(payload: Record<string, unknown>): Promise<FocusResult<FocusCompany>> {
  return call('producao', masterToken(), 'POST', '/empresas', payload);
}

export function updateCompany(id: number, payload: Record<string, unknown>): Promise<FocusResult<FocusCompany>> {
  return call('producao', masterToken(), 'PUT', `/empresas/${id}`, payload);
}

/** Lê a nota de teste direto na Focus: é a prova de que a homologação passou. */
export function getTestNote(token: string, ref: string): Promise<FocusResult<{ status?: string; cnpj_emitente?: string }>> {
  return call('homologacao', token, 'GET', `/nfce/${encodeURIComponent(ref)}`);
}
