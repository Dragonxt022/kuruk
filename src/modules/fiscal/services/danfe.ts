import QRCode from 'qrcode';
import bwipjs from 'bwip-js';
import { getSqlite } from '../../../core/database/connection';
import { appTimezone } from '../../../shared/datetime';
import { fiscalDocumentRepository, type FiscalDocumentRow } from '../repositories/FiscalDocumentRepository';
import { getEmpresa, type EmpresaFiscal } from './config';

/**
 * Dados do DANFE simplificado da NFC-e (modelo 65).
 *
 * A página de impressão é montada no servidor para não depender do estado do PDV e para
 * funcionar igual no navegador e no Electron. O XML autorizado continua sendo o documento
 * fiscal; o DANFE é o retrato legível dele: emitente, itens, totais, pagamento, chave,
 * protocolo e QR Code.
 */

export interface DanfeSale {
  customer_id: number | null;
  subtotal_cents: number;
  discount_cents: number;
  surcharge_cents: number;
  total_cents: number;
  change_cents: number;
  payment_method: string;
  created_at: string;
}

export interface DanfeItem {
  product_id: number;
  name: string;
  sku: string | null;
  ncm: string | null;
  qty: number;
  unit: string;
  unitPriceCents: number;
  totalCents: number;
}

export interface DanfePayment {
  name: string;
  type: string;
  amountCents: number;
  receivedCents: number | null;
  changeCents: number;
}

export interface DanfeData {
  doc: FiscalDocumentRow;
  empresa: EmpresaFiscal;
  sale: DanfeSale | null;
  items: DanfeItem[];
  payments: DanfePayment[];
  customerName: string | null;
  customerDocument: string | null;
  qrImage: string | null;
  barcodeSvg: string | null;
  keyGroups: string;
  endereco: string;
  emittedAtBr: string;
  authorizedAtBr: string;
  canceledAtBr: string;
  ambienteLabel: string;
  statusLabel: string;
}

const STATUS_LABEL: Record<string, string> = {
  pendente: 'Pendente',
  enviando: 'Enviando',
  autorizada: 'Autorizada',
  rejeitada: 'Rejeitada',
  cancelada: 'Cancelada',
  contingencia: 'Em contingência',
  inutilizada: 'Inutilizada',
};

const LEGACY_PAYMENT_LABEL: Record<string, string> = {
  dinheiro: 'Dinheiro',
  cartao_debito: 'Cartão de débito',
  cartao_credito: 'Cartão de crédito',
  pix: 'Pix',
  prazo: 'A prazo',
};

function fmtStamp(raw: string | null | undefined): string {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T').replace(/(\.\d+)?$/, '') + 'Z');
  if (Number.isNaN(d.getTime())) return String(raw);
  return d
    .toLocaleString('pt-BR', {
      timeZone: appTimezone(),
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    .replace(',', '');
}

function formatKey(key: string | null): string {
  return key ? key.replace(/(.{4})/g, '$1 ').trim() : '';
}

function enderecoEmpresa(empresa: EmpresaFiscal): string {
  const linha1 = [empresa.rua, empresa.numero].filter(Boolean).join(', ');
  const cidade = [empresa.cidade, empresa.uf].filter(Boolean).join(' - ');
  return [linha1, empresa.complemento, empresa.bairro, cidade, empresa.cep].filter(Boolean).join(', ');
}

export async function buildDanfe(docId: number): Promise<DanfeData | null> {
  const doc = fiscalDocumentRepository.findById(docId);
  if (!doc) return null;

  const db = getSqlite();
  const saleId = doc.sale_id;
  const sale = saleId
    ? (db
        .prepare(
          `SELECT customer_id, subtotal_cents, discount_cents, surcharge_cents, total_cents,
                  change_cents, payment_method, created_at
             FROM sales WHERE id = ?`,
        )
        .get(saleId) as DanfeSale | undefined) ?? null
    : null;

  const items = saleId
    ? (db
        .prepare(
          `SELECT si.product_id, si.product_name AS name, p.sku, p.ncm, p.unit,
                  si.qty, si.unit_price_cents AS unitPriceCents, si.total_cents AS totalCents
             FROM sale_items si
             LEFT JOIN products p ON p.id = si.product_id
            WHERE si.sale_id = ?
            ORDER BY si.id`,
        )
        .all(saleId) as unknown as DanfeItem[])
    : [];

  let payments = saleId
    ? (db
        .prepare(
          `SELECT method_name AS name, method_type AS type, amount_cents AS amountCents,
                  received_cents AS receivedCents, change_cents AS changeCents
             FROM sale_payments WHERE sale_id = ? ORDER BY id`,
        )
        .all(saleId) as unknown as DanfePayment[])
    : [];

  // Vendas antigas podem não ter linhas em sale_payments: usa a forma única de pagamento
  // congelada na própria venda, para o DANFE nunca sair sem a informação de pagamento.
  if (!payments.length && sale?.payment_method) {
    payments = [{
      name: LEGACY_PAYMENT_LABEL[sale.payment_method] ?? sale.payment_method,
      type: sale.payment_method,
      amountCents: sale.total_cents,
      receivedCents: null,
      changeCents: 0,
    }];
  }

  const customerId = doc.customer_id ?? sale?.customer_id ?? null;
  const customer = customerId
    ? (db.prepare('SELECT name, document FROM customers WHERE id = ?').get(customerId) as
        | { name: string; document: string | null }
        | undefined) ?? null
    : null;

  let qrImage: string | null = null;
  if (doc.qr_code) {
    try {
      qrImage = await QRCode.toDataURL(doc.qr_code, {
        margin: 1,
        width: 220,
        // Fundo branco opaco: sem isso o texto de "SEM VALOR FISCAL" atravessava o
        // QR Code na impressão de homologação e podia atrapalhar a leitura.
        color: { dark: '#000000ff', light: '#ffffffff' },
      });
    } catch {
      qrImage = null;
    }
  }

  let barcodeSvg: string | null = null;
  if (doc.key) {
    try {
      barcodeSvg = bwipjs.toSVG({
        bcid: 'code128',
        text: doc.key,
        scale: 2,
        height: 10,
        includetext: false,
        paddingwidth: 0,
        paddingheight: 0,
      });
    } catch {
      barcodeSvg = null;
    }
  }

  const empresa = getEmpresa();
  return {
    doc,
    empresa,
    sale,
    items,
    payments,
    customerName: customer?.name ?? null,
    customerDocument: customer?.document ?? doc.cpf_dest ?? null,
    qrImage,
    barcodeSvg,
    keyGroups: formatKey(doc.key),
    endereco: enderecoEmpresa(empresa),
    emittedAtBr: fmtStamp(doc.emitted_at),
    authorizedAtBr: fmtStamp(doc.authorized_at),
    canceledAtBr: fmtStamp(doc.canceled_at),
    ambienteLabel: doc.environment === 1 ? 'Produção' : 'Homologação',
    statusLabel: STATUS_LABEL[doc.status] ?? doc.status,
  };
}
