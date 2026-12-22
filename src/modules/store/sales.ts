import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { getService, hasService } from '../../core/services/registry';
import { audit } from '../../core/audit/service';
import { sumCents } from '../../shared/money';
import { addDays } from '../../shared/date';
import { assertAuth } from '../../shared/auth';
import { attachComplements } from '../../shared/lineGroupComplements';
import type { CommercialStockService, CommercialPricingService, CommercialStoreCreditService, CommercialLoyaltyService } from '../commercial/setup';
import type { FinanceCashService, FinanceReceivablesService, FinancePayMethodsService, FinanceAgreementsService, PaymentMethod } from '../finance/setup';
import type { FoodserviceKitchenService } from '../foodservice/setup';
import { productRepository } from '../commercial/repositories/ProductRepository';
import { kitItemRepository } from '../commercial/repositories/KitRepository';
import { recipeItemRepository } from '../commercial/repositories/RecipeRepository';
import { customerRepository } from '../commercial/repositories/CustomerRepository';
import { saleRepository, salePaymentRepository } from './repositories/SaleRepository';
import { receivableRepository } from '../finance/repositories/BillRepository';
import { agreementChargeRepository } from '../finance/repositories/AgreementRepository';
import { stockMovementRepository } from '../commercial/repositories/StockMovementRepository';
import { fifoCostEnabled, fifoUnitCostCents, restoreLotsForSale } from '../commercial/stock';
import { stockControlEnabled } from '../../core/config/stockControl';
import { scheduleSyncSoon } from '../../core/sync/scheduler';
import { createLogger } from '../../core/logger';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import { refundPointOrderInBackground } from '../kuruk-pay/cloud';

const log = createLogger('kitchen');

export interface SaleItemInput {
  productId: number;
  qty: number;
  unitPriceCents?: number;
  notes?: string;
  lineGroupUuid?: string;
  /** Cliente no local, item embalado para viagem. */
  paraViagem?: boolean;
}

export interface SalePaymentInput {
  methodId: number;
  amountCents: number;
  receivedCents?: number;
  customerId?: number;
  dueDate?: string;
  installments?: { count: number; firstDueDate: string };
  pointsUsed?: number;
  /** Kuruk Pay: pedido na maquininha Point que autorizou esta parcela. */
  pointOrderUuid?: string;
  pointBrand?: string;
  pointInstallments?: number;
  pointPaymentType?: string;
}

export interface SaleInput {
  items: SaleItemInput[];
  payments?: SalePaymentInput[];
  paymentMethod?: 'dinheiro' | 'cartao_debito' | 'cartao_credito' | 'pix' | 'prazo';
  paidCents?: number;
  discountCents?: number;
  surchargeCents?: number;
  /** Motivo do desconto/acréscimo, para auditoria (ver pdv.desconto_exige_motivo). */
  discountReason?: string;
  customerId?: number;
  /** Nome livre de quem comprou, para quem não está (ou não quer estar) cadastrado. */
  customerName?: string;
  dueDate?: string;
  clientRequestId?: string;
  /** `entrega` quando a venda é delivery; o ticket da cozinha usa para o ícone do KDS. */
  serviceType?: 'local' | 'entrega';
}

type SaleResult =
  | { ok: true; id: number; totalCents: number; changeCents: number; feeCents: number; receivableId?: number }
  | { ok: false; error: string };

const LEGACY_TYPE: Record<string, string> = {
  dinheiro: 'dinheiro', cartao_debito: 'debito', cartao_credito: 'credito', pix: 'pix', prazo: 'prazo',
};

function existingSaleByRequestId(clientRequestId: string): SaleResult | undefined {
  const sale = saleRepository.findByClientRequestId(clientRequestId) as
    | { id: number; total_cents: number; change_cents: number; receivable_id: number | null } | undefined;
  if (!sale) return undefined;
  const feeRow = salePaymentRepository.findFeeTotal(sale.id);
  return { ok: true, id: sale.id, totalCents: sale.total_cents, changeCents: sale.change_cents, feeCents: feeRow, receivableId: sale.receivable_id ?? undefined };
}

interface ResolvedItem {
  productId: number; name: string; qty: number; unitCents: number;
  costCents: number; totalCents: number; notes: string | null;
  lineGroupUuid: string | null;
  paraViagem: boolean;
  recipeConsumption?: { productId: number; qty: number }[];
  /** Produto excluído depois de servido: cobra, mas não há mais saldo para movimentar. */
  skipStock?: boolean;
}

interface ResolvedPayment {
  method: PaymentMethod;
  amountCents: number;
  receivedCents: number | null;
  changeCents: number;
  feeCents: number;
  customerId?: number;
  dueDate?: string;
  installments?: { count: number; firstDueDate: string };
  pointsUsed?: number;
  pointOrderUuid?: string;
  pointBrand?: string;
  pointInstallments?: number;
  pointPaymentType?: string;
}

/** UUID do pedido Point; qualquer outra coisa é descartada (não vai para o SQL). */
function validPointUuid(value: unknown): string | undefined {
  const s = String(value ?? '').trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) ? s : undefined;
}

function pointMeta(pay: SalePaymentInput): Partial<ResolvedPayment> {
  // Só faz sentido em cartão; ignora o campo se um cliente antigo mandar em outra forma.
  return {
    pointOrderUuid: validPointUuid(pay.pointOrderUuid),
    pointBrand: pay.pointBrand ? String(pay.pointBrand).slice(0, 32) : undefined,
    pointInstallments: Number.isFinite(Number(pay.pointInstallments)) && Number(pay.pointInstallments) > 0
      ? Math.round(Number(pay.pointInstallments)) : undefined,
    pointPaymentType: pay.pointPaymentType ? String(pay.pointPaymentType).slice(0, 32) : undefined,
  };
}

/** Ficha técnica: calcula custo e insumos do item produzido. Devolve a mensagem de erro, se houver. */
function attachRecipe(item: ResolvedItem, fifo: boolean, opts: { allowInactiveProducts?: boolean }): string | null {
  const recipeItems = recipeItemRepository.findRecipeByProduct(item.productId) as
    { recipeQty: number; id: number; name: string; cost_cents: number; active: number; track_stock: number }[];
  if (!recipeItems.length) return null;
  for (const ri of recipeItems) {
    if (!ri.active && !opts.allowInactiveProducts) {
      return `Insumo "${ri.name}" da ficha técnica de "${item.name}" está inativo.`;
    }
    if (!ri.track_stock && stockControlEnabled()) {
      return `Insumo "${ri.name}" não controla estoque — obrigatório para produtos com ficha técnica.`;
    }
  }
  let recipeCostCents = 0;
  const consumption: { productId: number; qty: number }[] = [];
  for (const ri of recipeItems) {
    const consumedQty = Math.round(ri.recipeQty * item.qty * 1000000) / 1000000;
    const inputUnitCost = fifo ? fifoUnitCostCents(ri.id, consumedQty, ri.cost_cents) : ri.cost_cents;
    recipeCostCents += Math.round(ri.recipeQty * inputUnitCost);
    consumption.push({ productId: ri.id, qty: consumedQty });
  }
  item.costCents = Math.round(recipeCostCents);
  item.recipeConsumption = consumption;
  return null;
}

function resolveSaleItems(
  input: SaleInput,
  pricing: CommercialPricingService,
  opts: { allowPriceOverride?: boolean; allowInactiveProducts?: boolean },
): ResolvedItem[] | { error: string } {
  const items: ResolvedItem[] = [];
  // Primeiro item de cada line_group_uuid = produto principal; os seguintes são
  // complementos. Serve para achar o preço do grupo (override ?? catálogo) mesmo
  // quando o cliente não manda `unitPriceCents` — o caso normal do PDV.
  const lineBase = new Map<string, number>();
  for (const item of input.items) {
    if (item.lineGroupUuid && !lineBase.has(item.lineGroupUuid)) {
      lineBase.set(item.lineGroupUuid, item.productId);
    }
  }
  // Custo FIFO: com o método em "fifo" (Configurações › Estoque), o custo da venda é o do
  // lote que a saída vai consumir — a média dos lotes que cobrem a quantidade. Produtos sem
  // lote caem no próprio custo (não há lote para consumir).
  const fifo = fifoCostEnabled();
  for (const item of input.items) {
    const p = productRepository.rawOne(
      'SELECT id, name, unit, price_cents, cost_cents, product_type, parent_product_id, active, deleted_at FROM products WHERE id = ?',
      item.productId,
    ) as { id: number; name: string; unit: string | null; price_cents: number; cost_cents: number; product_type: string; parent_product_id: number | null; active: number; deleted_at: string | null } | undefined;
    if (!p || ((!p.active || p.deleted_at) && !opts.allowInactiveProducts)) return { error: `Produto ${item.productId} não encontrado ou inativo.` };
    // Variante mestre (tipo 'variante' sem pai) é linha de estrutura, não mercadoria: ela
    // agrupa as filhas e não tem grade, preço nem estoque próprios que façam sentido numa
    // venda. As telas já não a oferecem, mas quem fecha a venda é aqui — carrinho antigo
    // no localStorage, comanda lançada antes de o produto virar mestre ou chamada direta na
    // API chegariam com ela e gerariam item vendido que ninguém consegue entregar.
    if (p.product_type === 'variante' && p.parent_product_id === null) {
      return { error: `"${p.name}" é um produto com variações — escolha a variação (tamanho, cor etc.) que será vendida.` };
    }
    if (!(item.qty > 0)) return { error: `Quantidade inválida para "${p.name}".` };
    // Peso vendido por kg/g/L/ml tem a mesma precisão do visor do PDV (3 casas).
    // Sem isso, "0,2345 kg" aparecia como "0,235 kg" mas o total usava 0,2345 —
    // diferença de centavos que o cliente percebia na balança.
    if (['kg', 'g', 'L', 'ml'].includes(String(p.unit ?? '').trim())) {
      item.qty = Math.round(item.qty * 1000) / 1000;
    }
    const baseProductId = item.lineGroupUuid ? lineBase.get(item.lineGroupUuid) : undefined;
    const complementCents =
      baseProductId != null && baseProductId !== p.id
        ? pricing.resolveComplementPrice(baseProductId, p.id)
        : null;
    if (opts.allowPriceOverride && item.unitPriceCents != null
        && (!Number.isFinite(item.unitPriceCents) || item.unitPriceCents < 0)) {
      return { error: `Preço inválido para "${p.name}".` };
    }
    const unitCents =
      opts.allowPriceOverride && item.unitPriceCents != null
        ? Math.round(item.unitPriceCents)
        : complementCents ?? pricing.resolvePrice(p.id, item.qty, input.customerId ?? null).unitCents;
    const notes = item.notes ?? null;
    const lineGroupUuid = item.lineGroupUuid ?? null;
    const paraViagem = item.paraViagem === true;
    items.push({
      productId: p.id, name: p.name, qty: item.qty, unitCents,
      costCents: fifo ? fifoUnitCostCents(p.id, item.qty, p.cost_cents) : p.cost_cents,
      totalCents: Math.round(unitCents * item.qty),
      notes, lineGroupUuid, paraViagem,
      ...(p.deleted_at ? { skipStock: true } : {}),
    });

    if (p.product_type === 'kit' || p.product_type === 'combo') {
      const kitComponents = kitItemRepository.findComponentsByProduct(p.id) as
        { compQty: number; id: number; name: string; cost_cents: number; active: number; product_type: string }[];
      for (const comp of kitComponents) {
        if (!comp.active && !opts.allowInactiveProducts) {
          return { error: `Componente "${comp.name}" do kit "${p.name}" está inativo.` };
        }
        const compQty = comp.compQty * item.qty;
        items.push({
          productId: comp.id, name: comp.name, qty: compQty,
          unitCents: 0, costCents: fifo ? fifoUnitCostCents(comp.id, compQty, comp.cost_cents) : comp.cost_cents, totalCents: 0,
          notes, lineGroupUuid, paraViagem,
        });
        // Pastel dentro do combo gasta massa e carne igual ao pastel avulso.
        if (comp.product_type === 'produzido') {
          const recipeError = attachRecipe(items[items.length - 1], fifo, opts);
          if (recipeError) return { error: recipeError };
        }
      }
    }

    if (p.product_type === 'produzido') {
      const recipeError = attachRecipe(items[items.length - 1], fifo, opts);
      if (recipeError) return { error: recipeError };
    }
  }
  return items;
}

/**
 * Nome do comprador congelado na venda, mesma ideia de sale_items.product_name: o histórico
 * mostra quem comprou naquele dia, não quem o cadastro virou depois.
 *
 * Cliente cadastrado tem o nome copiado do cadastro — é a identidade autoritativa e o que
 * a listagem mostra. Sem cadastro, vale o texto que o operador digitou (venda de balcão,
 * orçamento fechado no nome de quem passou na loja). Sem nenhum dos dois, fica null e a
 * tela mostra "—", como antes.
 */
function resolveCustomerName(input: SaleInput, customerId: number | null): string | null {
  if (customerId) {
    const c = customerRepository.rawOne(
      'SELECT name FROM customers WHERE id = ? AND deleted_at IS NULL',
      customerId,
    ) as { name: string } | undefined;
    if (c?.name) return c.name;
  }
  // typeof: nem toda rota que chega aqui passa por zod (o fechamento de comanda lê o
  // corpo cru), então o campo pode vir com qualquer coisa dentro.
  const typed = typeof input.customerName === 'string' ? input.customerName.trim() : '';
  return typed ? typed.slice(0, 120) : null;
}

/**
 * Cliente da venda. Normalmente é `input.customerId`, mas formas de pagamento que exigem
 * cliente (a prazo, convênio, crédito de loja, fidelidade) o carregam por pagamento — e o
 * PDV mandava só ali. O resultado era uma venda a prazo com `sales.customer_id` NULL: não
 * aparecia na ficha do cliente, não acumulava pontos, e o estorno no cancelamento (que se
 * guia por `sale.customer_id`) não tinha o que reverter.
 *
 * Só adota o cliente do pagamento quando todos os pagamentos que informam um apontam para o
 * mesmo — com dois clientes diferentes na mesma venda não há resposta certa, e aí fica NULL
 * como antes.
 */
function resolveSaleCustomerId(input: SaleInput, resolved: { customerId?: number | null }[]): number | null {
  if (input.customerId) return input.customerId;
  const ids = new Set(resolved.map((p) => p.customerId).filter((id): id is number => !!id));
  return ids.size === 1 ? [...ids][0] : null;
}

function resolveSalePayments(
  input: SaleInput,
  methods: FinancePayMethodsService,
  total: number,
  loyalty: CommercialLoyaltyService,
): ResolvedPayment[] | { error: string } {
  const resolved: ResolvedPayment[] = [];

  if (input.payments?.length) {
    for (const pay of input.payments) {
      const method = methods.get(Number(pay.methodId));
      if (!method) return { error: `Forma de pagamento ${pay.methodId} inexistente ou inativa.` };
      const amount = Math.round(pay.amountCents);
      if (!(amount > 0)) return { error: `Valor inválido para "${method.name}".` };
      let received: number | null = null;
      let change = 0;
      if (method.type === 'dinheiro') {
        received = Math.round(pay.receivedCents ?? amount);
        if (received < amount) return { error: `Recebido em "${method.name}" menor que a parcela.` };
        change = received - amount;
      }
      resolved.push({
        method, amountCents: amount, receivedCents: received, changeCents: change,
        feeCents: Math.round((amount * method.fee_bps) / 10000),
        customerId: pay.customerId, dueDate: pay.dueDate, installments: pay.installments, pointsUsed: pay.pointsUsed,
        ...(['debito', 'credito'].includes(method.type) ? pointMeta(pay) : {}),
      });
    }
  } else if (input.paymentMethod) {
    const type = LEGACY_TYPE[input.paymentMethod];
    const method = methods.getByType(type);
    if (!method) return { error: `Nenhuma forma de pagamento ativa do tipo "${type}".` };
    let received: number | null = null;
    let change = 0;
    if (method.type === 'dinheiro') {
      received = Math.round(input.paidCents ?? total);
      if (received < total) return { error: 'Valor recebido menor que o total.' };
      change = received - total;
    }
    resolved.push({ method, amountCents: total, receivedCents: received, changeCents: change,
      feeCents: Math.round((total * method.fee_bps) / 10000) });
  } else {
    return { error: 'Informe payments[] ou paymentMethod.' };
  }

  const paymentsSum = sumCents(...resolved.map((p) => p.amountCents));
  if (paymentsSum !== total) {
    return { error: `Pagamentos (${paymentsSum}) não fecham o total (${total}).` };
  }

  // O PDV limita o parcelamento pela configuração; a API precisa da mesma trava, senão
  // um cliente antigo/script fecha em 12x mesmo com o lojista tendo reduzido o máximo.
  const configuredMax = Number(settingsRepository.get('pdv.parcelas_max') ?? 12);
  const maxInstallments = Number.isFinite(configuredMax) && configuredMax >= 1
    ? Math.min(Math.floor(configuredMax), 24)
    : 12;

  for (const pay of resolved) {
    const custId = pay.customerId ?? input.customerId;
    if (pay.method.type === 'prazo') {
      if (!custId) return { error: 'Venda a prazo exige cliente.' };
      const count = pay.installments?.count ?? 1;
      if (count < 1 || count > maxInstallments) {
        return { error: `Parcelamento deve ser entre 1 e ${maxInstallments} vezes.` };
      }
    }
    if (pay.method.type === 'credito_loja' && !custId) {
      return { error: 'Pagamento com crédito de loja exige cliente.' };
    }
    if (pay.method.type === 'fidelidade') {
      if (!custId) return { error: 'Pagamento com pontos de fidelidade exige cliente.' };
      if (!loyalty.enabled()) return { error: 'Clube de fidelidade não está ativo.' };
      const expected = Math.round((pay.pointsUsed ?? 0) * loyalty.centsPerPoint());
      if (!pay.pointsUsed || expected !== pay.amountCents) {
        return { error: 'Quantidade de pontos não corresponde ao valor do pagamento.' };
      }
    }
    if (pay.method.type === 'convenio') {
      if (!custId) return { error: 'Pagamento por convênio exige cliente.' };
      const customer = customerRepository.rawOne('SELECT agreement_company_id FROM customers WHERE id = ? AND deleted_at IS NULL', custId) as
        { agreement_company_id: number | null } | undefined;
      if (!customer?.agreement_company_id) return { error: 'Cliente não possui convênio vinculado.' };
    }
  }

  return resolved;
}

export function createSale(
  req: Request,
  input: SaleInput,
  opts: {
    allowPriceOverride?: boolean; allowDiscount?: boolean; skipKitchenNotify?: boolean;
    /** Conta de mesa: o item já foi consumido, mesmo que o produto tenha saído do catálogo. */
    allowInactiveProducts?: boolean;
  } = {},
): SaleResult {
  assertAuth(req);

  if (input.clientRequestId) {
    const existing = existingSaleByRequestId(input.clientRequestId);
    if (existing) return existing;
  }

  const stock = getService<CommercialStockService>('commercial.stock');
  const pricing = getService<CommercialPricingService>('commercial.pricing');
  const storeCredit = getService<CommercialStoreCreditService>('commercial.storeCredit');
  const loyalty = getService<CommercialLoyaltyService>('commercial.loyalty');
  const cash = getService<FinanceCashService>('finance.cash');
  const methods = getService<FinancePayMethodsService>('finance.paymethods');
  const agreements = getService<FinanceAgreementsService>('finance.agreements');

  if (!input.items?.length) return { ok: false, error: 'Venda sem itens.' };
  const discount = Math.round(input.discountCents ?? 0);
  const surcharge = Math.round(input.surchargeCents ?? 0);
  if (discount < 0 || surcharge < 0) return { ok: false, error: 'Desconto/acréscimo inválido.' };
  // allowDiscount: o desconto já foi autorizado antes desta venda — é o caso do orçamento,
  // onde createQuote exigiu a permissão de quem cotou. Sem isso, um vendedor sem
  // store.sales.discount não consegue faturar um orçamento com desconto que ele nem fez.
  if ((discount > 0 || surcharge > 0) && !opts.allowDiscount && !req.user.permissions.has('store.sales.discount')) {
    return { ok: false, error: 'Permissão negada: store.sales.discount (desconto/acréscimo).' };
  }
  // A cobrança do motivo era só do PDV: chamada direta na API passava sem ele. O
  // orçamento fica de fora porque o desconto já foi autorizado e registrado na cotação.
  if ((discount > 0 || surcharge > 0) && !opts.allowDiscount
      && settingsRepository.getBool('pdv.desconto_exige_motivo', false)) {
    const reason = typeof input.discountReason === 'string' ? input.discountReason.trim() : '';
    if (!reason) return { ok: false, error: 'Informe o motivo do desconto/acréscimo.' };
  }

  const itemsResult = resolveSaleItems(input, pricing, opts);
  if ('error' in itemsResult) return { ok: false, error: itemsResult.error };
  const items = itemsResult;

  const subtotal = sumCents(...items.map((i) => i.totalCents));
  const total = subtotal - discount + surcharge;
  if (total < 0) return { ok: false, error: 'Desconto maior que o subtotal.' };

  const paymentsResult = resolveSalePayments(input, methods, total, loyalty);
  if ('error' in paymentsResult) return { ok: false, error: paymentsResult.error };
  const resolved = paymentsResult;

  // Uma venda tem um cliente só. Com o cliente da venda diferente do cliente de um
  // pagamento, o resgate de crédito/pontos saía de um e o estorno do cancelamento voltava
  // para o outro.
  const customerIds = new Set(resolved.map((p) => p.customerId).filter((id): id is number => !!id));
  if (input.customerId) customerIds.add(input.customerId);
  if (customerIds.size > 1) {
    return { ok: false, error: 'Os pagamentos estão em nome de clientes diferentes. Uma venda tem um cliente só.' };
  }

  const reg = cash.currentRegister();
  if (!reg) return { ok: false, error: 'Abra o caixa antes de realizar uma venda.' };

  const saleCustomerId = resolveSaleCustomerId(input, resolved);
  const customerName = resolveCustomerName(input, saleCustomerId);

  const totalChange = sumCents(...resolved.map((p) => p.changeCents));
  const totalFee = sumCents(...resolved.map((p) => p.feeCents));
  const primaryMethod = resolved.length === 1 ? resolved[0].method.type : 'multiplo';
  const legacyLabel: Record<string, string> = {
    dinheiro: 'dinheiro', debito: 'cartao_debito', credito: 'cartao_credito', pix: 'pix', prazo: 'prazo',
    outro: 'pix', multiplo: 'pix', credito_loja: 'pix', fidelidade: 'pix', convenio: 'pix',
  };

  let saleId = 0;
  let receivableId: number | undefined;
  let error: string | null = null;

  try {
    saleRepository.transaction(() => {
      saleId = saleRepository.create({
        customer_id: saleCustomerId,
        customer_name: customerName,
        subtotal_cents: subtotal,
        discount_cents: discount,
        surcharge_cents: surcharge,
        discount_reason: typeof input.discountReason === 'string' ? input.discountReason.trim().slice(0, 200) || null : null,
        total_cents: total,
        payment_method: legacyLabel[primaryMethod] ?? 'pix',
        paid_cents: resolved[0].receivedCents,
        change_cents: totalChange,
        cash_register_id: reg?.id ?? null,
        user_id: req.user.id,
        client_request_id: input.clientRequestId ?? null,
        uuid: randomUUID(),
      });

      for (const i of items) {
        saleRepository.rawRun(
          `INSERT INTO sale_items (sale_id, product_id, product_name, qty, unit_price_cents, cost_cents, total_cents, notes, line_group_uuid, para_viagem)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          saleId, i.productId, i.name, i.qty, i.unitCents, i.costCents, i.totalCents, i.notes, i.lineGroupUuid, i.paraViagem ? 1 : 0,
        );
        if (!i.skipStock) {
          const move = stock.moveRaw(req, i.productId, 'saida', i.qty, 'venda', 'sale', saleId, true);
          if (!move.ok) throw new Error(move.error);
        }
        if (i.recipeConsumption?.length) {
          for (const c of i.recipeConsumption) {
            const rmove = stock.moveRaw(req, c.productId, 'saida', c.qty, 'producao', 'sale', saleId, true);
            if (!rmove.ok) throw new Error(rmove.error);
          }
        }
      }

      let loyaltyEarnBaseCents = 0;
      for (const pay of resolved) {
        const custId = pay.customerId ?? input.customerId;
        let payReceivableId: number | null = null;
        let pointsUsed: number | null = null;

        if (pay.method.type === 'dinheiro' && reg) {
          cash.addMovement(req, reg.id, 'entrada', 'venda', pay.amountCents,
            `Venda #${saleId} (${pay.method.name})`, 'sale', saleId);
        }

        if (pay.method.type === 'prazo') {
          const receivables = getService<FinanceReceivablesService>('finance.receivables');
          const count = pay.installments?.count ?? 1;
          const firstDue = pay.installments?.firstDueDate ?? pay.dueDate ?? input.dueDate
            ?? new Date(Date.now() + 30 * 24 * 3600e3).toISOString().slice(0, 10);
          const base = Math.floor(pay.amountCents / count);
          const remainder = pay.amountCents - base * count;
          for (let n = 0; n < count; n++) {
            const amt = n === 0 ? base + remainder : base;
            const due = addDays(firstDue, 30 * n);
            const id = receivables.create({
              description: count > 1 ? `Venda a prazo #${saleId} — parcela ${n + 1}/${count}` : `Venda a prazo #${saleId}`,
              amountCents: amt, dueDate: due, customerId: custId,
              saleId, installmentNo: n + 1, installmentCount: count,
            });
            if (n === 0) payReceivableId = id;
          }
          receivableId = payReceivableId ?? receivableId;
        }

        if (pay.method.type === 'credito_loja') {
          const result = storeCredit.redeemRaw(req, custId!, pay.amountCents, `Venda #${saleId}`, 'sale', saleId);
          if (!result.ok) throw new Error(result.error);
        }

        if (pay.method.type === 'fidelidade') {
          pointsUsed = pay.pointsUsed ?? 0;
          const result = loyalty.redeemRaw(req, custId!, pointsUsed, `Venda #${saleId}`, 'sale', saleId);
          if (!result.ok) throw new Error(result.error);
        }

        if (pay.method.type === 'convenio') {
          const customer = customerRepository.rawOne('SELECT agreement_company_id FROM customers WHERE id = ?', custId) as { agreement_company_id: number };
          agreements.chargeAgreementRaw(saleId, customer.agreement_company_id, pay.amountCents);
        }

        if (pay.method.type !== 'credito_loja' && pay.method.type !== 'fidelidade') {
          loyaltyEarnBaseCents += pay.amountCents;
        }

        saleRepository.rawRun(
          `INSERT INTO sale_payments (sale_id, payment_method_id, method_name, method_type, amount_cents,
             fee_bps, fee_cents, received_cents, change_cents, receivable_id, points_used,
             point_order_uuid, point_brand, point_installments, point_payment_type)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          saleId, pay.method.id, pay.method.name, pay.method.type, pay.amountCents,
          pay.method.fee_bps, pay.feeCents, pay.receivedCents, pay.changeCents, payReceivableId, pointsUsed,
          pay.pointOrderUuid ?? null, pay.pointBrand ?? null, pay.pointInstallments ?? null,
          pay.pointPaymentType ?? null,
        );
      }
      if (receivableId) saleRepository.updateReceivable(saleId, receivableId);

      if (saleCustomerId && loyalty.enabled() && loyaltyEarnBaseCents > 0) {
        const points = loyalty.pointsForSaleCents(loyaltyEarnBaseCents);
        if (points > 0) loyalty.accrueRaw(req, saleCustomerId, points, `Venda #${saleId}`, 'sale', saleId);
      }
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) return { ok: false, error };
  audit(req, 'venda', 'sale', saleId, null, {
    total, feeCents: totalFee, payments: resolved.map((p) => ({ method: p.method.name, amount: p.amountCents })),
  });
  // skipKitchenNotify: fechamento de comanda passa aqui — os itens JÁ foram para a
  // cozinha um a um (ticket 'comanda' por lançamento, ver comandas/addItem); notificar
  // de novo geraria um ticket 'sale' duplicado com a comanda inteira no KDS.
  // A venda direta do PDV com o envio automático desligado também chega com
  // skipKitchenNotify (ver store-pdv.ejs) — aí a produção só sai pelo botão
  // "Enviar para cozinha". Comandas e demais fechamentos seguem o fluxo normal.
  if (!opts.skipKitchenNotify) {
    try {
      if (hasService('foodservice.kitchen')) {
        const kitchenItems = attachComplements(items, (i) => i.name);
        getService<FoodserviceKitchenService>('foodservice.kitchen').notifyOrder(req, {
          sourceType: 'sale', sourceId: saleId,
          serviceType: input.serviceType === 'entrega' ? 'entrega' : 'local',
          items: kitchenItems.map((i) => ({
            productId: i.productId,
            name: i.name,
            qty: i.qty,
            notes: i.notes ?? undefined,
            complements: i.complements,
          })),
        });
      }
    } catch (e) { log.error('falha ao notificar', e); }
  }
  // Empurra a venda para a nuvem em segundos, não no próximo ciclo: é o que faz o painel do
  // Kuruk Web mostrar o movimento de hoje. Agrupado e sem `await` — o caixa não espera a rede.
  scheduleSyncSoon();
  return { ok: true, id: saleId, totalCents: total, changeCents: totalChange, feeCents: totalFee, receivableId };
}

/* ---------- cancelSale sub-functions ---------- */

interface CancellationSale {
  id: number; customer_id: number | null; status: string;
  payment_method: string; total_cents: number; receivable_id: number | null;
}

function validateCancellation(
  sale: CancellationSale | undefined,
  saleReceivables: { id: number; status: string }[],
  agreementCharge: { id: number; invoiced_at: string | null } | undefined,
): string | null {
  if (!sale) return 'Venda não encontrada.';
  if (sale.status === 'cancelada') return 'Venda já cancelada.';
  if (saleReceivables.some((r) => r.status === 'recebida')) {
    return 'Conta a receber desta venda já foi recebida — estorne no financeiro antes de cancelar.';
  }
  if (agreementCharge?.invoiced_at) {
    return 'Cobrança de convênio desta venda já foi faturada — ajuste a fatura manualmente antes de cancelar.';
  }
  return null;
}

function reverseStockMovements(
  stock: CommercialStockService, req: Request,
  movements: { product_id: number; qty: number }[], saleId: number,
): string | null {
  for (const m of movements) {
    // skipLot: o lote de origem é devolvido por restoreLotsForSale (não cria lote novo).
    const move = stock.moveRaw(req, m.product_id, 'entrada', m.qty, 'cancelamento de venda', 'sale', saleId, true, null, { skipLot: true });
    if (!move.ok) return move.error;
    restoreLotsForSale(m.product_id, m.qty, 'sale', saleId);
  }
  return null;
}

function handleCashRefund(
  cash: FinanceCashService, req: Request,
  hasCashPayment: boolean,
  payments: { method_type: string; amount_cents: number }[],
  sale: CancellationSale, saleId: number,
): string | null {
  if (!hasCashPayment) return null;
  const reg = cash.currentRegister();
  if (!reg) return 'Abra o caixa para devolver o dinheiro do cancelamento.';
  const cashAmount = payments.length
    ? sumCents(...payments.filter((p) => p.method_type === 'dinheiro').map((p) => p.amount_cents))
    : sale.total_cents;
  cash.addMovement(req, reg.id, 'saida', 'pagamento', cashAmount, `Cancelamento venda #${saleId}`, 'sale', saleId);
  return null;
}

function cancelReceivablesAndAgreements(
  saleReceivables: { id: number }[],
  agreementCharge: { id: number } | undefined,
  saleId: number,
): void {
  if (saleReceivables.length) receivableRepository.cancelBySale(saleId);
  if (agreementCharge) agreementChargeRepository.softDelete(agreementCharge.id);
}

/**
 * Quanto cada cliente movimentou num extrato (crédito de troca ou pontos) por conta desta
 * venda. O estorno segue o extrato, e não `sales.customer_id`: é ele que diz de QUEM saiu o
 * saldo. Guiar-se pelo cliente da venda devolvia o saldo para outra pessoa (ou para
 * ninguém, em venda sem cliente) quando o pagamento vinha em nome de outro cadastro.
 */
function ledgerBySale(
  table: 'customer_credit_movements' | 'loyalty_point_movements',
  amountColumn: 'amount_cents' | 'points',
  type: string, saleId: number,
): { customer_id: number; amount: number }[] {
  return saleRepository.raw(
    `SELECT customer_id, COALESCE(SUM(${amountColumn}), 0) AS amount FROM ${table}
      WHERE ref_entity = 'sale' AND ref_id = ? AND type = ?
      GROUP BY customer_id`,
    String(saleId), type,
  ) as unknown as { customer_id: number; amount: number }[];
}

function reversePaymentsInvolvingCustomer(
  storeCredit: CommercialStoreCreditService, loyalty: CommercialLoyaltyService,
  req: Request, saleId: number,
): string | null {
  for (const m of ledgerBySale('customer_credit_movements', 'amount_cents', 'resgate', saleId)) {
    if (m.amount <= 0) continue;
    const r = storeCredit.reverseRaw(req, m.customer_id, m.amount, `Estorno cancelamento venda #${saleId}`, 'sale', saleId);
    if (!r.ok) return r.error;
  }
  for (const m of ledgerBySale('loyalty_point_movements', 'points', 'resgate', saleId)) {
    if (m.amount <= 0) continue;
    const r = loyalty.reverseRaw(req, m.customer_id, m.amount, `Estorno cancelamento venda #${saleId}`, 'sale', saleId);
    if (!r.ok) return r.error;
  }
  return null;
}

function reverseEarnedLoyaltyPoints(
  loyalty: CommercialLoyaltyService,
  req: Request, saleId: number,
): string | null {
  for (const m of ledgerBySale('loyalty_point_movements', 'points', 'ganho', saleId)) {
    if (m.amount <= 0) continue;
    const r = loyalty.reverseGrantRaw(req, m.customer_id, m.amount, `Estorno de pontos ganhos — venda cancelada #${saleId}`, 'sale', saleId);
    if (!r.ok) return r.error;
  }
  return null;
}

export function cancelSale(req: Request, saleId: number): { ok: true } | { ok: false; error: string } {
  assertAuth(req);
  const stock = getService<CommercialStockService>('commercial.stock');
  const storeCredit = getService<CommercialStoreCreditService>('commercial.storeCredit');
  const loyalty = getService<CommercialLoyaltyService>('commercial.loyalty');
  const cash = getService<FinanceCashService>('finance.cash');

  const sale = saleRepository.findFull(saleId) as CancellationSale | undefined;
  const payments = salePaymentRepository.findBySale(saleId);
  const saleReceivables = receivableRepository.findSaleReceivables(saleId) as { id: number; status: string }[];
  const agreementCharge = agreementChargeRepository.findBySale(saleId) as
    | { id: number; invoiced_at: string | null } | undefined;

  const err = validateCancellation(sale, saleReceivables, agreementCharge);
  if (err) return { ok: false, error: err };

  // Cancelar depois de uma devolução parcial devolveria o estoque e o dinheiro duas
  // vezes: os movimentos de devolução já repuseram parte do que a venda consumiu. Não há
  // como "cancelar a devolução" no sistema, então a venda fica travada para cancelamento
  // — o caminho correto é devolver o restante pela mesma tela.
  const activeReturns = saleRepository.rawOne(
    'SELECT COUNT(*) AS cnt FROM sale_returns WHERE sale_id = ? AND deleted_at IS NULL',
    saleId,
  ) as { cnt: number };
  if (activeReturns.cnt > 0) {
    return {
      ok: false,
      error: 'Esta venda já tem devolução registrada e não pode ser cancelada. Registre a devolução do restante em vez de cancelar.',
    };
  }

  // Cancelar a venda sem cancelar a nota deixaria uma NFC-e autorizada apontando para uma
  // venda que não existe mais — divergência fiscal que só aparece na apuração do contador.
  // Módulo fiscal ausente ou desligado: `hasService` é falso e a venda cancela normal.
  if (hasService('fiscal.documents')) {
    const fiscal = getService<{ hasLiveDocument(saleId: number): boolean }>('fiscal.documents');
    if (fiscal.hasLiveDocument(saleId)) {
      return {
        ok: false,
        error: 'Esta venda tem nota fiscal emitida. Cancele a nota em Notas Fiscais antes de cancelar a venda.',
      };
    }
  }

  const hasCashPayment = payments.some((p) => p.method_type === 'dinheiro') ||
    (payments.length === 0 && sale!.payment_method === 'dinheiro');
  const movements = stockMovementRepository.findMovementQtysByRef('sale', saleId);

  let error: string | null = null;
  try {
    saleRepository.transaction(() => {
      error = reverseStockMovements(stock, req, movements, saleId);
      if (error) throw new Error(error);

      error = handleCashRefund(cash, req, hasCashPayment, payments, sale!, saleId);
      if (error) throw new Error(error);

      cancelReceivablesAndAgreements(saleReceivables, agreementCharge, saleId);

      error = reversePaymentsInvolvingCustomer(storeCredit, loyalty, req, saleId);
      if (error) throw new Error(error);

      error = reverseEarnedLoyaltyPoints(loyalty, req, saleId);
      if (error) throw new Error(error);

      saleRepository.cancel(saleId, req.user.id);
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) return { ok: false, error };
  audit(req, 'venda_cancelar', 'sale', saleId, sale, { status: 'cancelada' });
  // Kuruk Pay: a venda foi cancelada, então a cobrança na maquininha também precisa
  // voltar. Best-effort e fora da transação — se o Mercado Pago estiver fora, o
  // histórico do Kuruk Pay ainda permite estornar manualmente.
  for (const p of payments as { point_order_uuid?: string | null }[]) {
    if (p.point_order_uuid) refundPointOrderInBackground(p.point_order_uuid);
  }
  // Best-effort: a venda já foi cancelada — falha na cozinha não pode desfazer isso.
  // Sem isso o KDS ficava com ticket pendente eterno de pedido que não existe mais.
  try {
    if (hasService('foodservice.kitchen')) {
      getService<FoodserviceKitchenService>('foodservice.kitchen').cancelTicketsForSource(req, 'sale', saleId);
    }
  } catch (e) { log.error('falha ao cancelar tickets de cozinha', e); }
  return { ok: true };
}

/* ---------- Devolução parcial ---------- */

export interface SaleReturnItemInput { productId: number; qty: number }
export interface SaleReturnInput {
  items: SaleReturnItemInput[];
  /** 'nenhum' só recompõe estoque; 'dinheiro' devolve da gaveta; 'credito_loja' gera vale. */
  refundMethod?: 'nenhum' | 'dinheiro' | 'credito_loja';
  notes?: string;
}

interface SoldLine {
  product_id: number;
  product_name: string;
  qty: number;
  /** Soma do que a linha custou na venda (já com preço por item, se houve). */
  total_cents: number;
  unit_price_cents: number;
}

/**
 * Linhas devolvíveis da venda: tudo que foi vendido, inclusive de graça (brinde, complemento
 * grátis). Ficam de fora os componentes de kit/combo, gravados com preço 0: eles voltam ao
 * estoque junto com o combo, e aceitá-los à parte devolvia a mesma peça duas vezes.
 * `total_cents` é a soma real das linhas — usar `MAX(unit_price_cents) * qty` devolvia mais
 * do que o cliente pagou quando o mesmo produto tinha preços diferentes ou quando havia
 * desconto no total da venda.
 */
export function soldLines(saleId: number): SoldLine[] {
  return saleRepository.raw(
    `SELECT product_id, product_name, SUM(qty) AS qty, SUM(total_cents) AS total_cents,
            MAX(unit_price_cents) AS unit_price_cents
       FROM sale_items si
      WHERE si.sale_id = ?
        AND (si.unit_price_cents > 0 OR NOT EXISTS (
          SELECT 1 FROM sale_items kit
            JOIN products kp ON kp.id = kit.product_id AND kp.product_type IN ('kit', 'combo')
            JOIN kit_items ki ON ki.kit_product_id = kit.product_id AND ki.deleted_at IS NULL
           WHERE kit.sale_id = si.sale_id AND ki.component_product_id = si.product_id))
      GROUP BY product_id ORDER BY product_name`,
    saleId,
  ) as unknown as SoldLine[];
}

export function returnedQtyByProduct(saleId: number): Map<number, number> {
  const rows = saleRepository.raw(
    `SELECT product_id, COALESCE(SUM(qty), 0) AS qty FROM sale_return_items
      WHERE sale_id = ? AND deleted_at IS NULL GROUP BY product_id`,
    saleId,
  ) as unknown as { product_id: number; qty: number }[];
  return new Map(rows.map((r) => [r.product_id, r.qty]));
}

/**
 * Devolve total ou parcialmente itens de uma venda concluída. Recompõe o estoque (incluindo
 * componentes de kit e insumos de ficha técnica, espelhando o que a venda consumiu) e,
 * quando pedido, devolve o valor em dinheiro (saída do caixa) ou em crédito de loja.
 * A venda original não é alterada: o histórico guarda venda + devoluções.
 */
interface ReturnItem {
  productId: number;
  name: string;
  qty: number;
  unitCents: number;
  totalCents: number;
}

/**
 * Ajusta a soma dos itens ao valor exato da devolução. A proporção do desconto é
 * arredondada por linha: sem este acerto, uma devolução total de venda com desconto
 * podia fechar um ou dois centavos abaixo do que o cliente pagou.
 */
function fitReturnTotal(items: ReturnItem[], targetCents: number): number {
  let diff = targetCents - sumCents(...items.map((i) => i.totalCents));
  for (let i = items.length - 1; i >= 0 && diff !== 0; i -= 1) {
    const next = items[i].totalCents + diff;
    if (next >= 0) {
      items[i].totalCents = next;
      diff = 0;
    } else {
      diff = next;
      items[i].totalCents = 0;
    }
  }
  return sumCents(...items.map((i) => i.totalCents));
}

export function returnSale(
  req: Request,
  saleId: number,
  input: SaleReturnInput,
): { ok: true; returnId: number; totalCents: number; refundCents: number; debtReducedCents: number; refundMethod: string } | { ok: false; error: string } {
  assertAuth(req);
  const sale = saleRepository.findFull(saleId) as
    | { id: number; status: string; customer_id: number | null; subtotal_cents: number; total_cents: number }
    | undefined;
  if (!sale) return { ok: false, error: 'Venda não encontrada.' };
  if (sale.status !== 'concluida') return { ok: false, error: 'Só é possível devolver itens de uma venda concluída.' };

  const requested = (input.items ?? []).filter((i) => i && i.productId && i.qty > 0);
  if (!requested.length) return { ok: false, error: 'Selecione ao menos um item para devolver.' };

  const stock = getService<CommercialStockService>('commercial.stock');
  const cash = getService<FinanceCashService>('finance.cash');
  const storeCredit = getService<CommercialStoreCreditService>('commercial.storeCredit');
  const loyalty = getService<CommercialLoyaltyService>('commercial.loyalty');

  const soldById = new Map(soldLines(saleId).map((l) => [l.product_id, l]));
  const alreadyReturned = returnedQtyByProduct(saleId);
  const returnedRow = saleRepository.rawOne(
    'SELECT COALESCE(SUM(total_cents), 0) AS total FROM sale_returns WHERE sale_id = ? AND deleted_at IS NULL',
    saleId,
  ) as { total: number };
  // Só é devolvível o que ainda não voltou, e o teto é o total efetivamente pago. Sem a
  // proporção, uma venda de R$ 100 com R$ 10 de desconto devolveria R$ 100.
  const refundableCents = Math.max(0, sale.total_cents - returnedRow.total);
  const paidRatio = sale.subtotal_cents > 0 ? sale.total_cents / sale.subtotal_cents : 1;
  const requestedByProduct = new Map<number, number>();

  const resolvedItems: ReturnItem[] = [];
  for (const it of requested) {
    const line = soldById.get(Number(it.productId));
    if (!line) return { ok: false, error: 'Item não pertence a esta venda.' };
    // Duas linhas do mesmo produto na mesma requisição somam: validar cada uma contra
    // o saldo isoladamente deixaria devolver 6+6 de um item que só tem 6.
    const remaining = line.qty - (alreadyReturned.get(line.product_id) ?? 0)
      - (requestedByProduct.get(line.product_id) ?? 0);
    const qty = Math.round(Number(it.qty) * 1e6) / 1e6;
    if (qty > remaining + 1e-6) {
      return { ok: false, error: `Quantidade de "${line.product_name}" maior que a disponível para devolução (${remaining}).` };
    }
    const linePortionCents = line.total_cents * (qty / line.qty);
    resolvedItems.push({
      productId: line.product_id,
      name: line.product_name,
      qty,
      unitCents: Math.round(line.total_cents / line.qty),
      totalCents: Math.round(linePortionCents * paidRatio),
    });
    requestedByProduct.set(line.product_id, (requestedByProduct.get(line.product_id) ?? 0) + qty);
  }

  let totalCents = sumCents(...resolvedItems.map((i) => i.totalCents));
  const allRemainingReturned = [...soldById.values()].every((line) => {
    const remaining = line.qty - (alreadyReturned.get(line.product_id) ?? 0);
    return remaining <= 1e-6 || (requestedByProduct.get(line.product_id) ?? 0) >= remaining - 1e-6;
  });
  // Devolução total fecha exatamente no que falta devolver; parcial nunca passa do saldo.
  // O fit espalha a diferença de arredondamento entre as linhas devolvidas.
  const targetCents = allRemainingReturned ? refundableCents : Math.min(totalCents, refundableCents);
  if (targetCents !== totalCents) totalCents = fitReturnTotal(resolvedItems, targetCents);

  const refundMethod = input.refundMethod ?? 'nenhum';
  if (!['nenhum', 'dinheiro', 'credito_loja'].includes(refundMethod)) {
    return { ok: false, error: 'Forma de reembolso inválida.' };
  }
  if (refundMethod === 'dinheiro' && !cash.currentRegister()) {
    return { ok: false, error: 'Abra o caixa para devolver em dinheiro.' };
  }
  if (refundMethod === 'credito_loja' && !sale.customer_id) {
    return { ok: false, error: 'Venda sem cliente cadastrado — devolva em dinheiro ou escolha "sem reembolso".' };
  }

  // Parcelas do carnê ainda em aberto: a devolução abate a dívida antes de devolver
  // qualquer valor. Sem isso, uma venda a prazo não paga devolvia dinheiro do caixa e o
  // cliente continuava devendo as parcelas.
  const openDebtCents = (saleRepository.rawOne(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM receivables
      WHERE sale_id = ? AND status = 'aberta' AND deleted_at IS NULL`,
    saleId,
  ) as { total: number }).total;
  const debtReducedCents = Math.min(totalCents, openDebtCents);
  const refundCents = refundMethod === 'nenhum' ? 0 : totalCents - debtReducedCents;

  // Teto do reembolso: o que o cliente pagou de fato, menos o que já foi devolvido.
  // Crédito de troca e pontos usados na venda só voltam como crédito de troca, nunca em
  // dinheiro; convênio é cobrado da empresa e não volta por aqui.
  if (refundCents > 0) {
    const caps = refundCaps(saleId, sale.total_cents);
    const cap = refundMethod === 'dinheiro' ? caps.cash : caps.credit;
    if (refundCents > cap) {
      const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
      return {
        ok: false,
        error: refundMethod === 'dinheiro'
          ? `Só é possível devolver ${brl(cap)} em dinheiro: o resto desta venda não foi pago em dinheiro, cartão ou Pix (foi a prazo, crédito de troca, pontos ou convênio). Use crédito de troca ou "sem reembolso" para o restante.`
          : `Só é possível devolver ${brl(cap)} em crédito de troca: o resto desta venda ainda não foi pago ou foi pago por convênio.`,
      };
    }
  }

  let returnId = 0;
  let error: string | null = null;
  /** Espelha o que a venda consumiu: o produto, as peças do combo e os insumos da ficha técnica. */
  const restock = (productId: number, qty: number, reason: string): void => {
    // skipLot: devolve ao lote de origem da venda (restoreLotsForSale), não cria lote novo.
    const move = stock.moveRaw(req, productId, 'entrada', qty, reason, 'sale_return', returnId, true, null, { skipLot: true });
    if (!move.ok) throw new Error(move.error);
    restoreLotsForSale(productId, qty, 'sale', saleId);
    const p = productRepository.rawOne('SELECT product_type FROM products WHERE id = ?', productId) as { product_type: string } | undefined;
    if (p?.product_type === 'kit' || p?.product_type === 'combo') {
      for (const c of kitItemRepository.findComponentsByProduct(productId) as { compQty: number; id: number }[]) {
        restock(c.id, c.compQty * qty, 'devolução (componente)');
      }
    }
    if (p?.product_type === 'produzido') {
      for (const ri of recipeItemRepository.findRecipeByProduct(productId) as { recipeQty: number; id: number }[]) {
        restock(ri.id, Math.round(ri.recipeQty * qty * 1e6) / 1e6, 'devolução (insumo)');
      }
    }
  };
  try {
    saleRepository.transaction(() => {
      returnId = Number(
        saleRepository.rawRun(
          `INSERT INTO sale_returns (sale_id, customer_id, refund_method, total_cents, refund_cents, debt_reduced_cents, notes, user_id, uuid)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          saleId, sale.customer_id, refundMethod, totalCents, refundCents, debtReducedCents,
          typeof input.notes === 'string' ? input.notes.trim().slice(0, 200) || null : null,
          req.user.id, randomUUID(),
        ).lastInsertRowid,
      );

      for (const it of resolvedItems) {
        saleRepository.rawRun(
          `INSERT INTO sale_return_items (return_id, sale_id, product_id, product_name, qty, unit_price_cents, total_cents, uuid)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          returnId, saleId, it.productId, it.name, it.qty, it.unitCents, it.totalCents, randomUUID(),
        );

        restock(it.productId, it.qty, 'devolução');
      }

      if (debtReducedCents > 0) {
        const reduced = receivableRepository.reduceOpenForSale(saleId, debtReducedCents);
        if (reduced !== debtReducedCents) throw new Error('As parcelas do carnê mudaram durante a devolução. Tente de novo.');
      }

      if (refundCents > 0 && refundMethod === 'credito_loja') {
        const r = storeCredit.grantRaw(req, sale.customer_id!, refundCents, `Devolução venda #${saleId}`, 'sale_return', returnId);
        if (!r.ok) throw new Error(r.error);
      }
      if (refundCents > 0 && refundMethod === 'dinheiro') {
        const reg = cash.currentRegister()!;
        cash.addMovement(req, reg.id, 'saida', 'pagamento', refundCents, `Devolução venda #${saleId}`, 'sale_return', returnId);
      }

      // Pontos ganhos na venda saem na proporção do que voltou. A meta é acumulada (tudo
      // que já foi devolvido) para os arredondamentos não somarem: na devolução total,
      // sai exatamente o que foi ganho.
      if (sale.total_cents > 0) {
        const returnedAfter = returnedRow.total + totalCents;
        for (const m of ledgerBySale('loyalty_point_movements', 'points', 'ganho', saleId)) {
          const target = returnedAfter >= sale.total_cents
            ? m.amount
            : Math.floor((m.amount * returnedAfter) / sale.total_cents);
          const already = loyaltyReversedByReturns(saleId, m.customer_id);
          const diff = target - already;
          if (diff > 0) {
            const r = loyalty.reverseGrantRaw(req, m.customer_id, diff, `Estorno de pontos — devolução venda #${saleId}`, 'sale_return', returnId);
            if (!r.ok) throw new Error(r.error);
          }
        }
      }
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) return { ok: false, error };
  audit(req, 'venda_devolver', 'sale', saleId, null, { returnId, totalCents, refundCents, debtReducedCents, refundMethod, items: resolvedItems });
  scheduleSyncSoon();
  return { ok: true, returnId, totalCents, refundCents, debtReducedCents, refundMethod };
}

/** Pontos já estornados pelas devoluções desta venda, para um cliente. */
function loyaltyReversedByReturns(saleId: number, customerId: number): number {
  return (saleRepository.rawOne(
    `SELECT COALESCE(SUM(m.points), 0) AS pts FROM loyalty_point_movements m
       JOIN sale_returns r ON m.ref_entity = 'sale_return' AND m.ref_id = CAST(r.id AS TEXT)
      WHERE r.sale_id = ? AND m.customer_id = ? AND m.type = 'estorno_ganho'`,
    saleId, customerId,
  ) as { pts: number }).pts ?? 0;
}

/**
 * Quanto ainda pode voltar ao cliente desta venda, por forma de reembolso.
 *  - dinheiro: o pago em dinheiro/cartão/Pix + parcelas do carnê já recebidas;
 *  - crédito de troca: isso mais o que foi pago com crédito de troca ou pontos.
 * Dos dois sai o que devoluções anteriores já reembolsaram. O crédito de troca devolvido
 * antes consome primeiro a parte paga com crédito/pontos, que não pode virar dinheiro.
 */
function refundCaps(saleId: number, saleTotalCents: number): { cash: number; credit: number } {
  const payments = salePaymentRepository.findBySale(saleId);
  const sale = saleRepository.rawOne('SELECT payment_method FROM sales WHERE id = ?', saleId) as { payment_method: string };
  const MONEY = new Set(['dinheiro', 'debito', 'credito', 'pix', 'outro']);
  const sumWhere = (pred: (t: string) => boolean) =>
    sumCents(...payments.filter((p) => pred(p.method_type)).map((p) => p.amount_cents));
  // Venda antiga sem sale_payments: só o rótulo legado diz como foi paga.
  const moneyPaid = payments.length ? sumWhere((t) => MONEY.has(t)) : (sale.payment_method === 'prazo' ? 0 : saleTotalCents);
  const storeValuePaid = sumWhere((t) => t === 'credito_loja' || t === 'fidelidade');
  const receivedDebt = (saleRepository.rawOne(
    `SELECT COALESCE(SUM(COALESCE(received_cents, amount_cents)), 0) AS total FROM receivables
      WHERE sale_id = ? AND status = 'recebida' AND deleted_at IS NULL`,
    saleId,
  ) as { total: number }).total;
  const prev = saleRepository.rawOne(
    `SELECT
       COALESCE(SUM(CASE WHEN refund_method = 'dinheiro' THEN COALESCE(refund_cents, total_cents) ELSE 0 END), 0) AS cash,
       COALESCE(SUM(CASE WHEN refund_method = 'credito_loja' THEN COALESCE(refund_cents, total_cents) ELSE 0 END), 0) AS credit
     FROM sale_returns WHERE sale_id = ? AND deleted_at IS NULL`,
    saleId,
  ) as { cash: number; credit: number };
  const realPaid = moneyPaid + receivedDebt;
  const credit = Math.max(0, realPaid + storeValuePaid - prev.cash - prev.credit);
  const cash = Math.max(0, Math.min(credit, realPaid - prev.cash - Math.max(0, prev.credit - storeValuePaid)));
  return { cash, credit };
}
