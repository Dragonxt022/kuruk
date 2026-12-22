/**
 * Emissão real de NFC-e pela Focus NFe.
 *
 * Regra que segura tudo: a nota é gravada ANTES de ser enviada, com uma referência única.
 * Se a internet cair no meio, ninguém sabe se a SEFAZ autorizou — então toda nova tentativa
 * começa perguntando à Focus pela referência, e só envia se ela não conhecer a nota. É o
 * que impede duas notas para a mesma venda.
 */
import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createLogger } from '../../../core/logger';
import { hasCapability } from '../../../core/capabilities/service';
import { validateCPF } from '../../../shared/documents';
import {
  FOCUS_PROVIDER, getConfig, getEmpresa, getFocusToken, markFocusTestPassed, type Environment,
} from './config';
import {
  CANCEL_WINDOW_MS, loadItems, loadSale, parseSqlUtc, sqlUtc, type CancellationResult, type EmissionResult,
} from './emission';
import { cancelNote, downloadXml, emitNote, getNote, type FocusNote } from './emitters/focus';
import { buildSalePayload, buildTestPayload, type PaymentRow, type PayloadResult } from './focusPayload';
import { onlyDigits } from './nfce';
import { fiscalXmlPath } from './paths';
import { checkReadiness } from './readiness';
import { fiscalDocumentRepository as docs, type FiscalDocumentRow } from '../repositories/FiscalDocumentRepository';

const log = createLogger('fiscal');
/** Notas sendo enviadas agora: o botão e a fila não podem mandar a mesma ao mesmo tempo. */
const busy = new Set<number>();

const LEGACY_TYPE: Record<string, string> = {
  dinheiro: 'dinheiro', cartao_credito: 'credito', cartao_debito: 'debito', pix: 'pix', prazo: 'prazo',
};

function loadPayments(saleId: number, legacy: string, totalCents: number): PaymentRow[] {
  const rows = docs.raw(
    `SELECT method_type, method_name, amount_cents, point_order_uuid
       FROM sale_payments WHERE sale_id = ? AND amount_cents > 0 ORDER BY id`,
    saleId,
  ) as unknown as PaymentRow[];
  if (rows.length) return rows;
  return [{ method_type: LEGACY_TYPE[legacy] ?? 'outro', method_name: legacy, amount_cents: totalCents, point_order_uuid: null }];
}

function salePayload(saleId: number, cpf: string | null, ambiente: Environment): PayloadResult {
  const sale = loadSale(saleId);
  if (!sale) return { ok: false, error: 'Venda não encontrada.' };
  if (sale.status !== 'concluida') return { ok: false, error: 'Só é possível emitir nota para uma venda concluída.' };
  return buildSalePayload({
    cfg: { ...getConfig(), ambiente },
    cnpj: getEmpresa().cnpj,
    sale,
    items: loadItems(saleId),
    payments: loadPayments(saleId, sale.payment_method, sale.total_cents),
    cpf,
  });
}

function fresh(id: number): FiscalDocumentRow {
  return docs.findById(id)!;
}

function result(doc: FiscalDocumentRow): EmissionResult {
  if (doc.status === 'rejeitada') {
    return { ok: false, status: 422, document: doc, error: doc.motive || 'A SEFAZ recusou a nota.' };
  }
  return { ok: true, document: doc };
}

function postpone(doc: FiscalDocumentRow, reason: string): void {
  // 1, 2, 4… até 30 minutos: insiste logo no começo sem martelar a Focus num dia sem internet.
  const minutes = Math.min(30, 2 ** Math.min(5, Math.max(0, fresh(doc.id).attempts - 1)));
  const next_attempt_at = sqlUtc(new Date(Date.now() + minutes * 60_000));
  // Nota já emitida que só espera XML ou confirmação não volta a ser "pendente".
  if (doc.status === 'autorizada' || doc.status === 'contingencia') docs.update(doc.id, { next_attempt_at });
  else docs.update(doc.id, { status: 'pendente', motive: reason, next_attempt_at });
}

function reject(doc: FiscalDocumentRow, reason: string, cstat: number | null = null): void {
  docs.update(doc.id, { status: 'rejeitada', motive: reason, cstat, next_attempt_at: null });
}

async function saveXml(doc: FiscalDocumentRow, token: string, note: FocusNote): Promise<void> {
  const xml = await downloadXml(doc.environment as Environment, token, note.caminho_xml_nota_fiscal);
  const key = onlyDigits(note.chave_nfe) || doc.key;
  if (!xml || !key) {
    // Autorizada sem XML continua na fila: o arquivo é o documento fiscal, tem de ser guardado.
    docs.update(doc.id, { next_attempt_at: sqlUtc(new Date(Date.now() + 5 * 60_000)) });
    return;
  }
  try {
    const file = fiscalXmlPath(key);
    fs.writeFileSync(file.absolute, xml, { mode: 0o600 });
    docs.update(doc.id, {
      xml_path: file.relative,
      xml_hash: crypto.createHash('sha256').update(xml).digest('hex'),
      protocol: /<nProt>(\d+)<\/nProt>/.exec(xml)?.[1] ?? doc.protocol,
      ...(fresh(doc.id).status === 'autorizada' ? { next_attempt_at: null } : {}),
    });
  } catch (e) {
    log.error('XML autorizado não pôde ser gravado', e);
    docs.update(doc.id, { next_attempt_at: sqlUtc(new Date(Date.now() + 5 * 60_000)) });
  }
}

async function applyReply(doc: FiscalDocumentRow, token: string, note: FocusNote): Promise<void> {
  const cstat = Number(note.status_sefaz) || null;
  if (note.status === 'autorizado') {
    const offline = note.contingencia_offline === true && note.contingencia_offline_efetivada !== true;
    docs.update(doc.id, {
      status: offline ? 'contingencia' : 'autorizada',
      number: Number(note.numero) || doc.number,
      serie: Number(note.serie) || doc.serie,
      key: onlyDigits(note.chave_nfe) || null,
      cstat,
      motive: offline ? 'SEFAZ fora do ar: a nota vale e será confirmada sozinha.' : (note.mensagem_sefaz ?? null),
      qr_code: note.qrcode_url ?? null,
      tp_emis: note.contingencia_offline ? 9 : 1,
      authorized_at: doc.authorized_at ?? sqlUtc(new Date()),
      next_attempt_at: offline ? sqlUtc(new Date(Date.now() + 10 * 60_000)) : null,
    });
    await saveXml(fresh(doc.id), token, note);
    if (doc.environment === 2 && !offline) markFocusTestPassed(doc.provider_ref!);
    return;
  }
  if (note.status === 'cancelado') {
    docs.update(doc.id, { status: 'cancelada', canceled_at: sqlUtc(new Date()), next_attempt_at: null });
    return;
  }
  if (note.status === 'erro_autorizacao') {
    reject(doc, note.mensagem_sefaz || 'A SEFAZ recusou a nota.', cstat);
    return;
  }
  postpone(doc, 'A nota ainda está em processamento.');
}

/** Leva uma nota adiante: consulta se já houve envio, envia se for preciso, grava o resultado. */
async function process(id: number): Promise<FiscalDocumentRow> {
  if (busy.has(id)) return fresh(id);
  busy.add(id);
  try {
    const doc = fresh(id);
    const ambiente = doc.environment as Environment;
    const token = getFocusToken(ambiente);
    const ref = doc.provider_ref!;
    if (!token) {
      postpone(doc, 'A loja está sem acesso à Focus NFe. Conecte de novo na configuração.');
      return fresh(id);
    }

    if (doc.attempts > 0) {
      const known = await getNote(ambiente, token, ref);
      const resend = known.ok ? known.note.status === 'erro_autorizacao' && doc.status === 'enviando' : known.status === 404;
      if (!resend) {
        if (known.ok) await applyReply(doc, token, known.note);
        else postpone(doc, known.error);
        return fresh(id);
      }
      if (doc.status === 'contingencia' || doc.status === 'autorizada') {
        postpone(doc, 'A Focus NFe não encontrou esta nota. Fale com o suporte.');
        return fresh(id);
      }
    }

    const built = doc.sale_id
      ? salePayload(doc.sale_id, doc.cpf_dest, ambiente)
      : buildTestPayload(getConfig(), getEmpresa().cnpj);
    if (!built.ok) {
      reject(doc, built.error);
      return fresh(id);
    }

    docs.update(id, { status: 'enviando', attempts: doc.attempts + 1 });
    const reply = await emitNote(ambiente, token, ref, built.payload);
    if (reply.ok) await applyReply(doc, token, reply.note);
    else if (reply.code === 'already_processed') {
      const known = await getNote(ambiente, token, ref);
      if (known.ok) await applyReply(doc, token, known.note);
      else postpone(doc, known.error);
    } else if (reply.semResposta || reply.code === 'pending_operation') postpone(doc, reply.error);
    else reject(doc, reply.error);
    return fresh(id);
  } catch (e) {
    log.error('falha ao processar nota', e);
    postpone(fresh(id), 'Falha inesperada no envio. O Kuruk vai tentar de novo.');
    return fresh(id);
  } finally {
    busy.delete(id);
  }
}

function blockers(): string | null {
  // O NCM geral é só diagnóstico: para emitir, valem os itens desta venda.
  const fails = checkReadiness().checks.filter((c) => c.status === 'fail' && c.id !== 'ncm');
  return fails.length ? fails.map((c) => c.detail).join(' ') : null;
}

export async function emitFocusSale(saleId: number, opts: { cpf?: string } = {}): Promise<EmissionResult> {
  const blocked = blockers();
  if (blocked) return { ok: false, error: blocked };

  // Nota de teste não conta quando a loja já emite de verdade.
  const live = docs.findBySale(saleId, getConfig().ambiente);
  if (live && ['autorizada', 'contingencia'].includes(live.status)) {
    return { ok: false, error: `Esta venda já tem a nota ${live.serie}/${live.number}.` };
  }
  if (live && ['pendente', 'enviando'].includes(live.status) && live.provider === FOCUS_PROVIDER) {
    return result(await process(live.id));
  }

  const cfg = getConfig();
  const sale = loadSale(saleId);
  if (!sale) return { ok: false, error: 'Venda não encontrada.', status: 404 };
  const typed = onlyDigits(opts.cpf);
  if (typed && !validateCPF(typed)) return { ok: false, error: 'CPF inválido. Confira os números.' };
  const registered = onlyDigits(sale.customer_document);
  const rejected = docs.findRejected(saleId, FOCUS_PROVIDER, cfg.ambiente);
  // Sem resposta do caixa vale o cadastro. Texto vazio é o "não" do cliente, e a nova
  // tentativa de uma nota rejeitada repete o que já tinha sido respondido.
  const fallback = rejected ? rejected.cpf_dest : validateCPF(registered) ? registered : null;
  const cpf = typed || (opts.cpf === undefined ? fallback : null);

  // Erro de cadastro (NCM, serviço, CSOSN) aparece antes de gravar qualquer coisa.
  const built = salePayload(saleId, cpf, cfg.ambiente);
  if (!built.ok) return { ok: false, error: built.error };

  let id: number;
  if (rejected) {
    id = rejected.id;
    docs.update(id, { status: 'enviando', cpf_dest: cpf, motive: null, next_attempt_at: null });
  } else {
    id = createDocument({ saleId, customerId: sale.customer_id, cpf, totalCents: sale.total_cents });
  }
  return result(await process(id));
}

function createDocument(input: { saleId: number | null; customerId: number | null; cpf: string | null; totalCents: number }): number {
  const cfg = getConfig();
  const uuid = randomUUID();
  return docs.create({
    model: '65',
    serie: cfg.serie,
    number: docs.nextPlaceholderNumber(),
    environment: cfg.ambiente,
    status: 'enviando',
    sale_id: input.saleId,
    customer_id: input.customerId,
    cpf_dest: input.cpf,
    is_test: cfg.ambiente === 2 ? 1 : 0,
    total_cents: input.totalCents,
    provider: FOCUS_PROVIDER,
    provider_ref: `kuruk${uuid.replace(/-/g, '')}`,
    uuid,
  });
}

/** Botão "Fazer o teste": nota de R$ 1,00 em homologação, sem precisar de venda. */
export async function emitFocusTest(): Promise<EmissionResult> {
  if (getConfig().ambiente !== 2) return { ok: false, error: 'O teste só existe em homologação.' };
  const blocked = blockers();
  if (blocked) return { ok: false, error: blocked };
  return result(await process(createDocument({ saleId: null, customerId: null, cpf: null, totalCents: 100 })));
}

export async function cancelFocusDocument(doc: FiscalDocumentRow, reason: string): Promise<CancellationResult> {
  const ambiente = doc.environment as Environment;
  const token = getFocusToken(ambiente);
  if (!token) return { ok: false, error: 'A loja está sem acesso à Focus NFe. Conecte de novo na configuração.' };
  if (busy.has(doc.id)) return { ok: false, error: 'Esta nota está sendo enviada agora. Aguarde um instante.' };
  const ref = doc.provider_ref!;

  busy.add(doc.id);
  try {
    if (doc.status === 'pendente' || doc.status === 'enviando') {
      // Desistir de uma nota que não saiu: só depois de a Focus confirmar que não a conhece.
      const known = doc.attempts > 0 ? await getNote(ambiente, token, ref) : null;
      if (known?.ok && known.note.status !== 'erro_autorizacao') {
        await applyReply(doc, token, known.note);
        return { ok: false, error: 'Esta nota chegou a ser enviada. Confira a situação dela e tente de novo.' };
      }
      if (known && !known.ok && known.status !== 404) return { ok: false, error: known.error };
      reject(doc, 'Envio cancelado antes de chegar à SEFAZ.');
      return { ok: true, document: fresh(doc.id) };
    }
    if (doc.status === 'contingencia') {
      return { ok: false, error: 'A SEFAZ ainda não confirmou esta nota. Tente cancelar daqui a pouco.' };
    }
    if (doc.status !== 'autorizada') return { ok: false, error: 'Só é possível cancelar nota autorizada.' };

    const authorizedAt = parseSqlUtc(doc.authorized_at);
    if (authorizedAt && Date.now() - authorizedAt.getTime() > CANCEL_WINDOW_MS) {
      return { ok: false, error: 'Já passaram 30 minutos da autorização, e a SEFAZ não aceita mais o cancelamento. Fale com o seu contador.' };
    }
    const motivo = reason.trim();
    if (motivo.length < 15) return { ok: false, error: 'Informe o motivo do cancelamento com pelo menos 15 caracteres.' };

    let reply = await cancelNote(ambiente, token, ref, motivo);
    // Sem resposta, ou "já processada": pode ter sido cancelada. Quem sabe é a consulta.
    if (!reply.ok && (reply.semResposta || reply.code === 'already_processed')) {
      const failed = reply;
      reply = await getNote(ambiente, token, ref);
      if (!reply.ok || reply.note.status !== 'cancelado') return { ok: false, error: failed.error, status: 502 };
    }
    if (!reply.ok) return { ok: false, error: reply.error };
    if (reply.note.status !== 'cancelado') {
      return { ok: false, error: reply.note.mensagem_sefaz || 'A SEFAZ não aceitou o cancelamento.' };
    }

    const xml = await downloadXml(ambiente, token, reply.note.caminho_xml_cancelamento);
    let cancelPath: string | null = null;
    if (xml && doc.key) {
      try {
        const file = fiscalXmlPath(doc.key, '-cancelamento');
        fs.writeFileSync(file.absolute, xml, { mode: 0o600 });
        cancelPath = file.relative;
      } catch (e) {
        log.error('XML de cancelamento não pôde ser gravado', e);
      }
    }
    docs.update(doc.id, {
      status: 'cancelada',
      canceled_at: sqlUtc(new Date()),
      cancel_cstat: Number(reply.note.status_sefaz) || null,
      // O evento repete o protocolo da autorização; o do cancelamento é o último do arquivo.
      cancel_protocol: xml ? ([...xml.matchAll(/<nProt>(\d+)<\/nProt>/g)].at(-1)?.[1] ?? null) : null,
      cancel_motive: motivo,
      cancel_xml_path: cancelPath,
    });
    return { ok: true, document: fresh(doc.id) };
  } finally {
    busy.delete(doc.id);
  }
}

/** Uma passada na fila. Para na primeira nota sem conexão: as outras teriam o mesmo destino. */
export async function runFocusQueue(): Promise<number> {
  let done = 0;
  for (const due of docs.dueForRetry(FOCUS_PROVIDER)) {
    const doc = await process(due.id);
    done++;
    if (doc.motive === 'Sem conexão com a Focus NFe.') break;
  }
  return done;
}

export function startFocusQueue(): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        if (hasCapability('fiscal.nfce')) await runFocusQueue();
      } catch (e) {
        log.error('fila de notas falhou', e);
      } finally {
        running = false;
      }
    })();
  }, 60_000);
  timer.unref();
  return timer;
}
