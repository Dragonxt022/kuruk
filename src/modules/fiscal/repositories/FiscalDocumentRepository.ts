import { randomUUID } from 'node:crypto';
import { BaseRepository, type Row } from '../../../core/database/repository';

export interface FiscalDocumentRow extends Row {
  id: number;
  model: string;
  serie: number;
  number: number;
  environment: number;
  key: string | null;
  status: string;
  sale_id: number | null;
  customer_id: number | null;
  cpf_dest: string | null;
  is_test: number;
  tp_emis: number;
  total_cents: number;
  protocol: string | null;
  cstat: number | null;
  motive: string | null;
  qr_code: string | null;
  xml_path: string | null;
  xml_hash: string | null;
  provider: string | null;
  provider_ref: string | null;
  attempts: number;
  next_attempt_at: string | null;
  emitted_at: string;
  authorized_at: string | null;
  canceled_at: string | null;
  cancel_protocol: string | null;
  cancel_cstat: number | null;
  cancel_motive: string | null;
  cancel_xml_path: string | null;
}

export class FiscalDocumentRepository extends BaseRepository<FiscalDocumentRow> {
  constructor() {
    super('fiscal_documents');
  }

  findBySale(saleId: number, environment?: number): FiscalDocumentRow | undefined {
    return this.rawOne(
      `SELECT * FROM fiscal_documents
       WHERE sale_id = ? AND deleted_at IS NULL AND status <> 'cancelada'
         AND (? IS NULL OR environment = ?)
       ORDER BY id DESC LIMIT 1`,
      saleId, environment ?? null, environment ?? null,
    ) as FiscalDocumentRow | undefined;
  }

  /** Existe nota válida (autorizada ou a caminho) para esta venda? Usado para barrar
   * o cancelamento da venda enquanto o documento fiscal continuar de pé. */
  hasLiveDocument(saleId: number): boolean {
    const row = this.rawOne(
      `SELECT 1 AS x FROM fiscal_documents
       WHERE sale_id = ? AND deleted_at IS NULL
         AND status IN ('pendente', 'enviando', 'autorizada', 'contingencia')
         -- Nota de homologação da Focus não tem valor fiscal, e a SEFAZ só deixa cancelar em
         -- 30 minutos: travar a venda por causa dela não teria saída.
         AND NOT (is_test = 1 AND COALESCE(provider, '') = 'focus')
       LIMIT 1`,
      saleId,
    ) as { x: number } | undefined;
    return !!row;
  }

  /**
   * Fila de um emissor: pendentes cuja hora já chegou, envios interrompidos (o programa
   * fechou no meio), contingências por confirmar e autorizadas cujo XML ainda não baixou.
   */
  dueForRetry(provider: string, limit = 20): FiscalDocumentRow[] {
    return this.raw(
      `SELECT * FROM fiscal_documents
       WHERE deleted_at IS NULL AND provider = ?
         AND (next_attempt_at IS NULL OR next_attempt_at <= datetime('now'))
         AND (status IN ('pendente', 'contingencia')
              OR (status = 'enviando' AND updated_at <= datetime('now', '-2 minutes'))
              OR (status = 'autorizada' AND xml_path IS NULL))
       ORDER BY id ASC LIMIT ?`,
      provider,
      limit,
    ) as FiscalDocumentRow[];
  }

  /** Última tentativa recusada da venda: é reaproveitada, com a mesma referência na Focus. */
  findRejected(saleId: number, provider: string, environment: number): FiscalDocumentRow | undefined {
    return this.rawOne(
      `SELECT * FROM fiscal_documents
       WHERE sale_id = ? AND provider = ? AND environment = ? AND status = 'rejeitada'
         AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`,
      saleId, provider, environment,
    ) as FiscalDocumentRow | undefined;
  }

  /**
   * Número provisório (negativo) para a nota que ainda não foi numerada: na Focus quem
   * numera é ela, na resposta, e a coluna não aceita vazio.
   */
  nextPlaceholderNumber(): number {
    const row = this.rawOne('SELECT MIN(0, MIN(number)) - 1 AS n FROM fiscal_documents') as unknown as { n: number | null };
    return row.n ?? -1;
  }
}

export class FiscalSequenceRepository extends BaseRepository {
  constructor() {
    super('fiscal_sequences');
  }

  /**
   * Reserva o próximo número da série de forma atômica.
   *
   * O `UPDATE ... RETURNING` sob transação garante que dois caixas na mesma máquina nunca
   * levem o mesmo número — número repetido é rejeição na SEFAZ e trabalho manual de
   * inutilização depois.
   */
  reserveNext(model: string, serie: number, environment: number): number {
    return this.transaction(() => {
      this.rawRun(
        `INSERT INTO fiscal_sequences (model, serie, environment, next_number, uuid)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(model, serie, environment) DO NOTHING`,
        model,
        serie,
        environment,
        randomUUID(),
      );
      const row = this.rawOne(
        `UPDATE fiscal_sequences SET next_number = next_number + 1, updated_at = datetime('now')
         WHERE model = ? AND serie = ? AND environment = ?
         RETURNING next_number - 1 AS reserved`,
        model,
        serie,
        environment,
      ) as { reserved: number };
      return row.reserved;
    });
  }

  peek(model: string, serie: number, environment: number): number {
    const row = this.rawOne(
      'SELECT next_number FROM fiscal_sequences WHERE model = ? AND serie = ? AND environment = ?',
      model,
      serie,
      environment,
    ) as { next_number: number } | undefined;
    return row?.next_number ?? 1;
  }
}

export const fiscalDocumentRepository = new FiscalDocumentRepository();
export const fiscalSequenceRepository = new FiscalSequenceRepository();
