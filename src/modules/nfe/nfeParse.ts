/**
 * Leitura e validação de NF-e (modelo 55, versão 4.00) a partir do XML.
 *
 * Responsabilidade desta camada: transformar XML → estrutura de domínio, validando o
 * que dá para validar sem banco (versão, modelo, chave, CNPJ do emitente, números,
 * produtos mínimos). A classificação contra o catálogo fica em `nfeResolve.ts`.
 *
 * Nada aqui escreve no banco — preview e commit reutilizam estas mesmas funções para
 * nunca divergir entre "o que o usuário viu" e "o que foi gravado".
 */
import { parseXml, findNode, xmlAttr, xmlChild, xmlChildren, xmlChildText, xmlNumberText } from './xmlParser';

export class NfeDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NfeDocumentError';
  }
}

export interface NfeEmitente {
  cnpj: string;
  nome: string | null;
  fantasia: string | null;
  ie: string | null;
  phone: string | null;
  cep: string | null;
  street: string | null;
  number: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
}

/** Rastreabilidade de lote que a NF-e pode trazer no item (`<rastro>`). */
export interface NfeRastro {
  code: string;
  /** Validade no formato YYYY-MM-DD. */
  expiresAt: string | null;
  /** Quantidade do lote na unidade da nota (qLote), quando informada. */
  qty: number | null;
}

export interface NfeDetItem {
  line: number;
  cProd: string;
  ean: string | null;
  description: string;
  ncm: string | null;
  /** CEST declarado no item (7 dígitos), quando o fornecedor informa. */
  cest: string | null;
  /** Origem da mercadoria (0-8) do grupo de ICMS. */
  origem: number | null;
  /** CSOSN (Simples Nacional) e CST (Regime Normal) declarados no ICMS. */
  csosn: string | null;
  cst: string | null;
  cfop: string | null;
  unit: string | null;
  qty: number;
  unitCostCents: number;
  totalCents: number;
  /** Unidade tributável (uTrib) — costuma ser a unidade de VENDA quando uCom é caixa. */
  unitTrib: string | null;
  /** EAN tributável (cEANTrib) — quando difere de cEAN, indica embalagem. */
  eanTrib: string | null;
  qtyTrib: number | null;
  unitCostTribCents: number | null;
  /** Lotes declarados no item (nLote/dVal/qLote). Vazio quando a nota não traz rastro. */
  rastros: NfeRastro[];
}

export interface NfeParsed {
  version: string;
  accessKey: string;
  serie: string | null;
  number: string | null;
  issuedAt: string | null;
  emitente: NfeEmitente;
  totalCents: number;
  items: NfeDetItem[];
}

/** EAN/GTIN da NF-e: `SEM GTIN` e vazio viram null (campo "ausente"). */
export function normalizeEan(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  if (!t || /^sem\s*gtin$/i.test(t)) return null;
  return t;
}

/** Normaliza uma data da NF-e para YYYY-MM-DD (o leiaute usa essa forma em dVal/dFab). */
function normalizeDate(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Arredonda um número/string decimal ("7.19", "7.190000") para centavos inteiros. */
export function centsFromNumber(value: number | string | null | undefined): number | null {
  if (value == null) return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

/** Dígito verificador da chave de acesso (módulo 11, pesos 2..9 da direita p/ esquerda). */
function accessKeyCheckDigit(base: string): number {
  let sum = 0;
  let weight = 2;
  for (let idx = base.length - 1; idx >= 0; idx--) {
    sum += Number(base[idx]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return dv >= 10 ? 0 : dv;
}

function accessKeyValid(key: string): boolean {
  if (!/^\d{44}$/.test(key)) return false;
  return accessKeyCheckDigit(key.slice(0, 43)) === Number(key[43]);
}

function requiredChildText(scope: ReturnType<typeof xmlChild>, field: string): string {
  const v = xmlChildText(scope, field);
  if (!v) throw new NfeDocumentError(`Campo obrigatório ausente: ${field}.`);
  return v;
}

/** Normaliza um código fiscal numérico (NCM/CEST) — só aceita o tamanho esperado. */
function fiscalDigits(raw: string | null | undefined, length: number): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length === length ? digits : null;
}

/** Texto de código tributário (CSOSN/CST): só dígitos, preserva zeros à esquerda. */
function fiscalCode(raw: string | null | undefined, maxLength: number): string | null {
  const digits = (raw ?? '').replace(/\D/g, '').slice(0, maxLength);
  return digits || null;
}

export function parseNfeDocument(xml: string): NfeParsed {
  let root;
  try {
    root = parseXml(xml);
  } catch (e) {
    throw new NfeDocumentError(e instanceof Error ? `XML inválido: ${e.message}` : 'XML inválido.');
  }

  const infNFe = findNode(root, 'infNFe');
  if (!infNFe) throw new NfeDocumentError('Arquivo não parece uma NF-e: <infNFe> não encontrado.');

  const version = xmlAttr(infNFe, 'versao') ?? '';
  if (version !== '4.00') {
    throw new NfeDocumentError(`Versão da NF-e não suportada: "${version || 'ausente'}". Esperado 4.00.`);
  }

  const ide = xmlChild(infNFe, 'ide');
  if (!ide) throw new NfeDocumentError('NF-e sem o bloco <ide>.');
  const model = requiredChildText(ide, 'mod');
  if (model !== '55') {
    throw new NfeDocumentError(`Modelo não suportado: "${model}". Esperado 55.`);
  }

  // Chave de acesso: atributo Id="NFe<44 dígitos>" do infNFe.
  const idAttr = xmlAttr(infNFe, 'Id') ?? '';
  const keyDigits = idAttr.replace(/\D/g, '');
  if (keyDigits.length !== 44) throw new NfeDocumentError('Chave de acesso da NF-e ausente ou incompleta.');
  if (!accessKeyValid(keyDigits)) {
    const esperado = accessKeyCheckDigit(keyDigits.slice(0, 43));
    throw new NfeDocumentError(
      `Chave de acesso da NF-e com dígito verificador inválido: o arquivo traz ${keyDigits[43]}, ` +
      `mas o correto para esta chave é ${esperado}. O XML pode ter sido gerado sem calcular o DV ` +
      '(ferramenta de teste) ou estar corrompido — confira com o emitente.',
    );
  }
  const accessKey = keyDigits;

  const emit = xmlChild(infNFe, 'emit');
  if (!emit) throw new NfeDocumentError('NF-e sem o bloco do emitente <emit>.');
  const cnpj = requiredChildText(emit, 'CNPJ').replace(/\D/g, '');
  if (!/^\d{14}$/.test(cnpj)) throw new NfeDocumentError('CNPJ do emitente inválido.');

  const serie = xmlChildText(ide, 'serie')?.trim() ?? null;
  const number = xmlChildText(ide, 'nNF')?.trim() ?? null;
  const issuedAt = xmlChildText(ide, 'dhEmi')?.trim() ?? xmlChildText(ide, 'dEmi')?.trim() ?? null;

  const dets = xmlChildren(infNFe, 'det').sort((a, b) => {
    const na = Number(xmlAttr(a, 'nItem') ?? 0);
    const nb = Number(xmlAttr(b, 'nItem') ?? 0);
    return na - nb;
  });

  const items: NfeDetItem[] = [];
  for (let idx = 0; idx < dets.length; idx++) {
    const det = dets[idx];
    const prod = xmlChild(det, 'prod');
    if (!prod) continue;
    const description = xmlChildText(prod, 'xProd')?.replace(/\s+/g, ' ').trim() ?? '';
    const cProd = xmlChildText(prod, 'cProd')?.trim() ?? '';
    if (!description || !cProd) {
      throw new NfeDocumentError(`Item ${idx + 1} da NF-e sem descrição/código do produto.`);
    }
    const qty = xmlNumberText(prod, 'qCom');
    if (qty == null || !(qty > 0)) throw new NfeDocumentError(`Item ${idx + 1}: quantidade (qCom) inválida.`);
    let unitCost = centsFromNumber(xmlNumberText(prod, 'vUnCom'));
    if (unitCost == null) {
      const vProd = xmlNumberText(prod, 'vProd');
      unitCost = vProd != null ? centsFromNumber(vProd / qty) : null;
    }
    if (unitCost == null || !(unitCost > 0)) throw new NfeDocumentError(`Item ${idx + 1}: custo unitário (vUnCom) inválido.`);
    const total = centsFromNumber(xmlNumberText(prod, 'vProd'));
    // Bloco de ICMS: fica em <det><imposto><ICMS>, e o grupo interno varia com o
    // regime (ICMS00, ICMSSN102, …) — lê o primeiro filho de <ICMS> em vez de fixar
    // o nome da tag.
    const icmsGroup = xmlChild(xmlChild(det, 'imposto'), 'ICMS')?.children[0] ?? null;
    const origemRaw = icmsGroup ? Number(xmlChildText(icmsGroup, 'orig')) : NaN;
    const origem = Number.isInteger(origemRaw) && origemRaw >= 0 && origemRaw <= 8 ? origemRaw : null;
    items.push({
      line: idx + 1,
      cProd,
      ean: normalizeEan(xmlChildText(prod, 'cEAN')),
      description,
      ncm: fiscalDigits(xmlChildText(prod, 'NCM'), 8),
      cest: fiscalDigits(xmlChildText(prod, 'CEST'), 7),
      origem,
      csosn: icmsGroup ? fiscalCode(xmlChildText(icmsGroup, 'CSOSN'), 3) : null,
      cst: icmsGroup ? fiscalCode(xmlChildText(icmsGroup, 'CST'), 3) : null,
      cfop: xmlChildText(prod, 'CFOP')?.trim() || null,
      unit: xmlChildText(prod, 'uCom')?.trim() || null,
      qty,
      unitCostCents: unitCost,
      totalCents: total ?? Math.round(unitCost * qty),
      unitTrib: xmlChildText(prod, 'uTrib')?.trim() || null,
      eanTrib: normalizeEan(xmlChildText(prod, 'cEANTrib')),
      qtyTrib: xmlNumberText(prod, 'qTrib'),
      unitCostTribCents: centsFromNumber(xmlNumberText(prod, 'vUnTrib')),
      rastros: xmlChildren(prod, 'rastro')
        .map((r) => ({
          code: (xmlChildText(r, 'nLote') ?? '').trim(),
          expiresAt: normalizeDate(xmlChildText(r, 'dVal')),
          qty: xmlNumberText(r, 'qLote'),
        }))
        .filter((r) => r.code),
    });
  }

  if (!items.length) throw new NfeDocumentError('A NF-e não possui itens (det/prod) aproveitáveis.');

  const totalTag = xmlChild(xmlChild(infNFe, 'total'), 'ICMSTot');
  const declaredTotal = centsFromNumber(xmlNumberText(totalTag, 'vNF'));
  const totalCents = declaredTotal ?? items.reduce((acc, it) => acc + it.totalCents, 0);

  const ender = xmlChild(emit, 'enderEmit');
  const emitField = (tag: string): string | null => {
    const v = ender ? xmlChildText(ender, tag) : null;
    return v?.trim() || null;
  };

  return {
    version,
    accessKey,
    serie,
    number,
    issuedAt,
    emitente: {
      cnpj,
      nome: xmlChildText(emit, 'xNome')?.trim() ?? null,
      fantasia: xmlChildText(emit, 'xFant')?.trim() ?? null,
      ie: xmlChildText(emit, 'IE')?.trim() || null,
      phone: xmlChildText(emit, 'fone')?.trim() || null,
      cep: emitField('CEP'),
      street: emitField('xLgr'),
      number: emitField('nro'),
      complement: emitField('xCpl'),
      district: emitField('xBairro'),
      city: emitField('xMun'),
      state: emitField('UF'),
    },
    totalCents,
    items,
  };
}
