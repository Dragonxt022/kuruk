/**
 * Conversa com a API da Focus NFe para emitir, consultar e cancelar NFC-e.
 *
 * Usa sempre o token DESTA loja. A distinção que importa é entre "a Focus respondeu que
 * não" e "não sei se ela recebeu" (`semResposta`): no segundo caso a nota pode ter sido
 * autorizada, então quem chama consulta pela referência antes de mandar de novo.
 */
import type { Environment } from '../config';

const TIMEOUT_MS = 45_000;

export interface FocusNote {
  status?: string;
  status_sefaz?: string;
  mensagem_sefaz?: string;
  chave_nfe?: string;
  numero?: string;
  serie?: string;
  caminho_xml_nota_fiscal?: string;
  caminho_xml_cancelamento?: string;
  qrcode_url?: string;
  contingencia_offline?: boolean;
  contingencia_offline_efetivada?: boolean;
}

export type FocusReply =
  | { ok: true; note: FocusNote }
  | { ok: false; semResposta: boolean; status: number; code: string; error: string };

function baseUrl(ambiente: Environment): string {
  const override = process.env.KURUK_FOCUS_API_BASE;
  const url = override || (ambiente === 1 ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
  return url.replace(/\/+$/, '');
}

function auth(token: string): string {
  return `Basic ${Buffer.from(`${token}:`).toString('base64')}`;
}

function errorText(body: Record<string, unknown>, status: number): string {
  if (status === 401 || status === 403) {
    return 'A Focus NFe não aceitou o acesso desta loja. Abra a configuração da nota fiscal e conecte de novo.';
  }
  const erros = Array.isArray(body.erros) ? (body.erros as { mensagem?: string }[]) : [];
  return erros.map((e) => e.mensagem).filter(Boolean).join(' ')
    || String(body.mensagem ?? `A Focus NFe respondeu ${status}.`);
}

async function call(
  ambiente: Environment, token: string, method: string, path: string, body?: unknown,
): Promise<FocusReply> {
  try {
    const res = await fetch(`${baseUrl(ambiente)}/v2${path}`, {
      method,
      headers: { Authorization: auth(token), 'Content-Type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && json) return { ok: true, note: json as FocusNote };
    return {
      ok: false,
      semResposta: res.ok || res.status >= 500 || res.status === 429,
      status: res.status,
      code: String(json?.codigo ?? ''),
      error: errorText(json ?? {}, res.status),
    };
  } catch {
    return { ok: false, semResposta: true, status: 0, code: 'sem_conexao', error: 'Sem conexão com a Focus NFe.' };
  }
}

export function emitNote(ambiente: Environment, token: string, ref: string, payload: unknown): Promise<FocusReply> {
  return call(ambiente, token, 'POST', `/nfce?ref=${encodeURIComponent(ref)}`, payload);
}

export function getNote(ambiente: Environment, token: string, ref: string): Promise<FocusReply> {
  return call(ambiente, token, 'GET', `/nfce/${encodeURIComponent(ref)}`);
}

export function cancelNote(ambiente: Environment, token: string, ref: string, justificativa: string): Promise<FocusReply> {
  return call(ambiente, token, 'DELETE', `/nfce/${encodeURIComponent(ref)}`, { justificativa });
}

/** Baixa o XML. `null` quando não veio: a fila tenta de novo depois. */
export async function downloadXml(ambiente: Environment, token: string, path: string | undefined): Promise<string | null> {
  // Só caminho relativo: um endereço completo faria o token ir para outro servidor.
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  try {
    const res = await fetch(`${baseUrl(ambiente)}${path}`, {
      headers: { Authorization: auth(token) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const xml = await res.text();
    return xml.includes('<') ? xml : null;
  } catch {
    return null;
  }
}
