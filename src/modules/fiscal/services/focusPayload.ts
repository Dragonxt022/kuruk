/**
 * Traduz uma venda do PDV para os campos de NFC-e da Focus NFe.
 *
 * Só monta o que o Kuruk sabe com certeza. Regime Normal e os CSOSN que exigem cálculo de
 * imposto são recusados aqui, com explicação: melhor não emitir do que emitir com imposto
 * zerado em silêncio.
 */
import type { FiscalConfig } from './config';
import type { SaleItemFiscalRow, SaleRow } from './emission';
import { localDateTimeWithOffset, onlyDigits } from './nfce';

export const HOMOLOG_TEXT = 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
/** CSOSN que não pedem alíquota, base nem crédito. */
const CSOSN_SEM_CALCULO = new Set(['102', '103', '300', '400', '500']);

export interface PaymentRow {
  method_type: string;
  method_name: string;
  amount_cents: number;
  point_order_uuid: string | null;
}

export type PayloadResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

const reais = (cents: number) => Math.round(cents) / 100;

/** Reparte um valor entre os itens, proporcional ao preço, sem perder nem criar centavo. */
export function splitCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (rest <= 0) break;
    out[i] += 1;
    rest -= 1;
  }
  return out;
}

function payment(p: PaymentRow): Record<string, unknown> {
  const valor = { valor_pagamento: reais(p.amount_cents) };
  const outros = (descricao: string) => ({ forma_pagamento: '99', descricao_pagamento: descricao, ...valor });
  switch (p.method_type) {
    case 'dinheiro': return { forma_pagamento: '01', ...valor };
    // "2" = maquininha avulsa: a integrada exigiria o CNPJ da credenciadora e a autorização.
    case 'credito': return { forma_pagamento: '03', tipo_integracao: '2', ...valor };
    case 'debito': return { forma_pagamento: '04', tipo_integracao: '2', ...valor };
    case 'pix':
      return p.point_order_uuid
        ? { forma_pagamento: '17', tipo_integracao: '2', ...valor }
        : { forma_pagamento: '20', ...valor };
    case 'fidelidade': return { forma_pagamento: '19', ...valor };
    case 'credito_loja': return { forma_pagamento: '21', ...valor };
    case 'prazo': return outros('Venda a prazo');
    case 'convenio': return outros('Convenio');
    default: return outros(String(p.method_name || 'Outros').slice(0, 60).padEnd(2, '.'));
  }
}

function header(cnpj: string): Record<string, unknown> {
  return {
    cnpj_emitente: onlyDigits(cnpj),
    // A SEFAZ recusa diferença maior que 5 minutos: é sempre a hora do ENVIO.
    data_emissao: localDateTimeWithOffset(new Date()),
    natureza_operacao: 'VENDA AO CONSUMIDOR',
    presenca_comprador: '1',
    modalidade_frete: '9',
    local_destino: '1',
    indicador_inscricao_estadual_destinatario: '9',
  };
}

function taxError(cfg: FiscalConfig, csosn: string, name?: string): string | null {
  if (cfg.crt !== 1) {
    return 'Por enquanto o Kuruk emite nota apenas para empresas do Simples Nacional. Fale com o suporte.';
  }
  if (!CSOSN_SEM_CALCULO.has(csosn)) {
    return `${name ? `O produto "${name}" usa` : 'A configuração usa'} o CSOSN ${csosn}, que ainda não é aceito. Confira com o seu contador (102 é o mais comum).`;
  }
  return null;
}

export function buildSalePayload(input: {
  cfg: FiscalConfig;
  cnpj: string;
  sale: SaleRow;
  items: SaleItemFiscalRow[];
  payments: PaymentRow[];
  cpf: string | null;
}): PayloadResult {
  const { cfg, sale } = input;
  if (sale.total_cents <= 0) return { ok: false, error: 'Venda sem valor a pagar não gera nota.' };

  const service = input.items.find((i) => i.product_type === 'servico');
  if (service) {
    return {
      ok: false,
      error: `"${service.product_name}" é um serviço e não pode sair na NFC-e. A nota de serviço é emitida pela prefeitura.`,
    };
  }
  // Adicional de R$ 0,00 ("sem cebola") não é mercadoria vendida; a SEFAZ recusa item sem valor.
  const rows = input.items.filter((i) => Number(i.total_cents) > 0);
  if (!rows.length) return { ok: false, error: 'Venda sem itens com valor.' };

  const weights = rows.map((r) => Number(r.total_cents));
  const gross = weights.reduce((a, b) => a + b, 0);
  if (gross - sale.discount_cents + sale.surcharge_cents !== sale.total_cents) {
    return { ok: false, error: 'Os itens não fecham com o total da venda. Fale com o suporte.' };
  }
  const discounts = splitCents(sale.discount_cents, weights);
  const surcharges = splitCents(sale.surcharge_cents, weights);

  const items: Record<string, unknown>[] = [];
  for (const [index, row] of rows.entries()) {
    const ncm = onlyDigits(row.ncm);
    if (ncm.length !== 8) {
      return { ok: false, error: `O produto "${row.product_name}" está sem NCM. Preencha em Dados fiscais dos produtos.` };
    }
    const qty = Number(row.qty);
    if (!(qty > 0)) return { ok: false, error: `Quantidade inválida em "${row.product_name}".` };
    const csosn = row.csosn || cfg.csosnPadrao || '102';
    const invalid = taxError(cfg, csosn, row.product_name);
    if (invalid) return { ok: false, error: invalid };

    const unit = String(row.unit_fiscal || row.unit || 'UN').trim().slice(0, 6).toUpperCase() || 'UN';
    const unitValue = Number((Number(row.total_cents) / 100 / qty).toFixed(10));
    const gtin = onlyDigits(row.barcode);
    const cest = onlyDigits(row.cest);
    items.push({
      numero_item: String(index + 1),
      codigo_produto: String(row.sku || row.product_id).slice(0, 60),
      // Em homologação a SEFAZ exige este texto no primeiro item.
      descricao: cfg.ambiente === 2 && index === 0 ? HOMOLOG_TEXT : row.product_name.trim().slice(0, 120),
      codigo_ncm: ncm,
      ...(cest.length === 7 ? { cest } : {}),
      // Mercadoria com ST já recolhida sai com CFOP próprio quando o padrão é a venda comum.
      cfop: csosn === '500' && cfg.cfop === '5102' ? '5405' : onlyDigits(cfg.cfop) || '5102',
      unidade_comercial: unit,
      unidade_tributavel: unit,
      quantidade_comercial: qty,
      quantidade_tributavel: qty,
      valor_unitario_comercial: unitValue,
      valor_unitario_tributavel: unitValue,
      valor_bruto: reais(Number(row.total_cents)),
      ...(discounts[index] ? { valor_desconto: reais(discounts[index]) } : {}),
      ...(surcharges[index] ? { valor_outras_despesas: reais(surcharges[index]) } : {}),
      ...(validGtin(gtin) ? { codigo_barras_comercial: gtin, codigo_barras_tributavel: gtin } : {}),
      icms_origem: String(row.origem ?? cfg.origemPadrao),
      icms_situacao_tributaria: csosn,
    });
  }

  return {
    ok: true,
    payload: {
      ...header(input.cnpj),
      ...(input.cpf ? { cpf_destinatario: input.cpf } : {}),
      informacoes_adicionais_contribuinte: `Venda ${sale.id}`,
      items,
      formas_pagamento: input.payments.map(payment),
    },
  };
}

/** Código interno da loja com 13 dígitos não é GTIN: sem o dígito certo a SEFAZ recusa. */
export function validGtin(code: string): boolean {
  if (![8, 12, 13, 14].includes(code.length)) return false;
  const body = code.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  // Prefixo 2 é reservado para uso interno (balança).
  return (10 - (sum % 10)) % 10 === Number(code.slice(-1)) && !(code.length === 13 && code[0] === '2');
}

/** Nota de R$ 1,00 do botão "Fazer o teste": não depende de produto, venda nem caixa. */
export function buildTestPayload(cfg: FiscalConfig, cnpj: string): PayloadResult {
  const csosn = cfg.csosnPadrao || '102';
  const invalid = taxError(cfg, csosn);
  if (invalid) return { ok: false, error: invalid };
  return {
    ok: true,
    payload: {
      ...header(cnpj),
      informacoes_adicionais_contribuinte: 'Teste de configuracao do Kuruk',
      items: [{
        numero_item: '1', codigo_produto: 'TESTE', descricao: HOMOLOG_TEXT, codigo_ncm: '61091000',
        cfop: '5102', unidade_comercial: 'UN', unidade_tributavel: 'UN',
        quantidade_comercial: 1, quantidade_tributavel: 1,
        valor_unitario_comercial: 1, valor_unitario_tributavel: 1, valor_bruto: 1,
        icms_origem: '0', icms_situacao_tributaria: csosn === '500' ? '102' : csosn,
      }],
      formas_pagamento: [{ forma_pagamento: '01', valor_pagamento: 1 }],
    },
  };
}
