/**
 * Ligação da loja com a Focus NFe, feita pela nuvem do Kuruk (é lá que vive o token master).
 *
 * O certificado e a senha saem desta máquina UMA vez, só depois de o lojista autorizar, e a
 * nuvem os repassa à Focus sem gravar.
 */
import fs from 'node:fs';
import { cloudFetch, type BillingResult } from '../../../core/billing/service';
import { settingsRepository } from '../../../core/repositories/SettingsRepository';
import { getSecret } from '../../../core/secrets/service';
import { currentCertificate } from './certificate';
import {
  focusTestRef, getConfig, getCsc, getCscTeste, getEmpresa, markFocusConnected, SECRET_CERT_PASSWORD, setFocusToken,
} from './config';
import { onlyDigits } from './nfce';

export interface FocusCloudStatus {
  /** Quanto a nota fiscal soma na mensalidade, e se o cliente já aceitou. */
  plano: {
    precoCents: number | null;
    notasIncluidas: number | null;
    mensalidadeCents: number | null;
    aceitoEm: string | null;
  };
  disponivel: boolean;
  producaoLiberada: boolean;
  cadastrada: boolean;
  testeOk: boolean;
}

export function focusCloudStatus(): Promise<BillingResult<FocusCloudStatus>> {
  return cloudFetch<FocusCloudStatus>('/api/fiscal/status', { signal: AbortSignal.timeout(8000) });
}

function post<T>(path: string, body: unknown): Promise<BillingResult<T>> {
  return cloudFetch<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // A Focus valida o certificado na hora; a nuvem espera até 30 s por ela.
    signal: AbortSignal.timeout(45_000),
  });
}

export function acceptFocusPrice(precoCents: number): Promise<BillingResult<{ ok: true }>> {
  return post<{ ok: true }>('/api/fiscal/aceite', { precoCents });
}

export async function connectFocus(autorizado: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!autorizado) return { ok: false, error: 'Marque a autorização para enviar o certificado.' };
  const empresa = getEmpresa();
  const cfg = getConfig();
  const cert = currentCertificate();
  const file = settingsRepository.get('fiscal.cert_arquivo');
  const senha = getSecret(SECRET_CERT_PASSWORD);
  if (!cert || !file || !senha) return { ok: false, error: 'Envie o certificado digital primeiro.' };
  // Matriz e filial compartilham a raiz (8 dígitos); fora disso o arquivo é de outra empresa.
  const cnpj = onlyDigits(empresa.cnpj);
  if (cert.cnpj && cert.cnpj.slice(0, 8) !== cnpj.slice(0, 8)) {
    return { ok: false, error: 'O certificado é de outro CNPJ. Confira os dados da empresa.' };
  }

  const res = await post<{ tokenHomologacao: string }>('/api/fiscal/empresa', {
    ...empresa,
    autorizado: true,
    crt: cfg.crt,
    serie: cfg.serie,
    proximoNumero: cfg.proximoNumero,
    csc: getCsc() || undefined,
    idCsc: cfg.idCsc || undefined,
    cscTeste: getCscTeste() || undefined,
    idCscTeste: cfg.idCscTeste || undefined,
    certificadoBase64: fs.readFileSync(file).toString('base64'),
    certificadoSenha: senha,
  });
  if (!res.ok) return res;
  setFocusToken(2, res.data.tokenHomologacao);
  markFocusConnected();
  return { ok: true };
}

/** Pede o acesso de produção; a nuvem confere a nota de teste na Focus antes de entregar. */
export async function unlockFocusProduction(): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await post<{ tokenProducao: string }>('/api/fiscal/producao', { ref: focusTestRef() });
  if (!res.ok) return res;
  setFocusToken(1, res.data.tokenProducao);
  return { ok: true };
}
