import { getSqlite } from '../database/connection';
import { impersonate } from '../auth/systemContext';
import { cloudBaseUrl, cloudAuthHeaders } from '../catalog/submissionQueue';
import { getService, hasService } from '../services/registry';
import { createLogger, describeError } from '../logger';
import { flushTelemetry, getMachineInventory } from '../telemetry/service';
import { machineId } from '../license/service';
import { withLegacyBrandHeaders } from '../http/brandHeaders';
import { settingsRepository } from '../repositories/SettingsRepository';
import { forcarAtualizacaoSilenciosa, getUpdateState } from '../updater';

const log = createLogger('commands');

/**
 * Executa, no desktop, os comandos que chegaram do Kuruk Web.
 *
 * Por que a intenção vem pela fila em vez de o celular escrever direto na nuvem: o pull do
 * sync insere linhas direto nas tabelas, sem passar pelos services de domínio. Um orçamento
 * criado assim não teria validação de produto, nem preço resolvido pela tabela do cliente —
 * `pricing.resolvePrice` só roda aqui. Então a nuvem guarda o pedido e esta função chama o
 * mesmo `createQuote` que a tela do desktop chama.
 *
 * A execução acontece no nome de quem pediu (`impersonate`): permissão e trilha de auditoria
 * saem corretas, e não como "sistema".
 */

export interface PendingCommand {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  created_by_user_uuid: string | null;
}

interface QuoteItemPayload {
  productUuid: string;
  qty: number;
  /** Observação da linha ("sem cebola", "cor a definir") — igual à do PDV. */
  notes?: string | null;
}

interface QuoteCommandPayload {
  items?: QuoteItemPayload[];
  customerUuid?: string | null;
  customerName?: string | null;
  discountCents?: number | null;
  surchargeCents?: number | null;
  validUntil?: string | null;
  notes?: string | null;
}

/** Serviço de orçamentos exposto pelo módulo store (nunca importar o módulo direto). */
interface StoreQuotesService {
  createQuote: (
    req: import('express').Request,
    input: {
      items: { productId: number; qty: number; notes?: string }[];
      customerId?: number;
      customerName?: string;
      discountCents?: number;
      surchargeCents?: number;
      validUntil?: string;
      notes?: string;
    },
  ) => { ok: true; id: number; totalCents: number } | { ok: false; error: string };
}

/** Serviço de contas a receber exposto pelo módulo finance. */
interface FinanceReceivablesService {
  settleFull: (
    req: import('express').Request,
    id: number,
    input: { paymentMethodType?: string; settledAt?: string },
  ) =>
    | {
        ok: true;
        settledCents: number;
        rolledOverCents: number;
        rolloverTarget: 'existing' | 'new' | null;
        registeredInCash: boolean;
      }
    | { ok: false; status: number; error: string; code?: string };
}

interface ReceiveCommandPayload {
  receivableUuid?: string;
  methodType?: string;
  settledAt?: string;
}

/**
 * "Receber conta" pedido pelo celular. A conta vem por uuid (o id local não vale entre
 * máquinas) e a forma de pagamento vem por TIPO — o desktop resolve para a forma local
 * daquele tipo, porque `payment_methods` é configuração por máquina e não sincroniza.
 */
function handleReceivableReceive(cmd: PendingCommand): HandlerResult {
  const req = impersonate(localIdByUuid('users', cmd.created_by_user_uuid) ?? 0);
  if (!req) return { ok: false, error: 'O usuário que pediu não existe mais nesta máquina ou está inativo.' };
  if (!req.user.permissions.has('finance.receivables.receive')) {
    return { ok: false, error: 'O cargo deste usuário não permite receber contas.' };
  }
  const p = cmd.payload as ReceiveCommandPayload;
  const id = localIdByUuid('receivables', p.receivableUuid);
  if (!id) return { ok: false, error: 'A conta não existe mais neste computador.' };

  const receivables = getService<FinanceReceivablesService>('finance.receivables');
  const out = receivables.settleFull(req, id, { paymentMethodType: p.methodType, settledAt: p.settledAt });
  if (!out.ok) return { ok: false, error: out.error };
  return {
    ok: true,
    result: {
      settledCents: out.settledCents,
      rolledOverCents: out.rolledOverCents,
      registeredInCash: out.registeredInCash,
    },
  };
}

function db() {
  return getSqlite();
}

/** O celular só conhece uuid — `id` é local a cada máquina e não vale entre instalações. */
function localIdByUuid(table: string, uuid: string | null | undefined): number | null {
  if (!uuid) return null;
  const row = db()
    .prepare(`SELECT id FROM ${table} WHERE uuid = ? AND deleted_at IS NULL`)
    .get(uuid) as { id: number } | undefined;
  return row?.id ?? null;
}

type HandlerResult = { ok: true; result: Record<string, unknown> } | { ok: false; error: string };

function handleQuoteCreate(cmd: PendingCommand): HandlerResult {
  const req = impersonate(localIdByUuid('users', cmd.created_by_user_uuid) ?? 0);
  if (!req) return { ok: false, error: 'O usuário que pediu não existe mais nesta máquina ou está inativo.' };
  if (!req.user.permissions.has('store.quotes.create')) {
    return { ok: false, error: 'O cargo deste usuário não permite mais criar orçamentos.' };
  }

  const p = cmd.payload as QuoteCommandPayload;
  if (!Array.isArray(p.items) || !p.items.length) return { ok: false, error: 'Orçamento sem itens.' };

  const items: { productId: number; qty: number; notes?: string }[] = [];
  for (const item of p.items) {
    const productId = localIdByUuid('products', item.productUuid);
    if (!productId) return { ok: false, error: 'Um dos produtos não existe mais no cadastro.' };
    items.push({
      productId,
      qty: Number(item.qty),
      notes: item.notes ? String(item.notes).slice(0, 200) : undefined,
    });
  }

  /**
   * Desconto e acréscimo passam pela MESMA porta da tela: `createQuote` exige
   * `store.sales.discount` e recusa quem não tem. Não repito a checagem aqui de
   * propósito — duas guardas para a mesma regra viram duas verdades no dia em que uma
   * delas mudar. O celular esconde os campos de quem não pode (é usabilidade), e quem
   * mandar o valor na mão mesmo assim recebe a recusa do serviço.
   */
  const discountCents = Math.max(0, Math.round(Number(p.discountCents) || 0));
  const surchargeCents = Math.max(0, Math.round(Number(p.surchargeCents) || 0));

  const customerId = localIdByUuid('customers', p.customerUuid) ?? undefined;
  const quotes = getService<StoreQuotesService>('store.quotes');
  // Sem `unitPriceCents`: o preço é resolvido aqui pelo mesmo caminho da tela (tabela de
  // preço do cliente, faixa de quantidade). O celular só sugere produto e quantidade.
  const result = quotes.createQuote(req, {
    items,
    customerId,
    customerName: !customerId && p.customerName ? p.customerName : undefined,
    discountCents: discountCents || undefined,
    surchargeCents: surchargeCents || undefined,
    validUntil: p.validUntil ?? undefined,
    notes: p.notes ?? undefined,
  });
  if (!result.ok) return { ok: false, error: result.error };
  // O uuid vai junto para o celular abrir o orçamento recém-criado: o `id` é local desta
  // máquina e não serve para achar o registro que subiu para a nuvem.
  const uuid = db().prepare('SELECT uuid FROM quotes WHERE id = ?').get(result.id) as { uuid: string } | undefined;
  return {
    ok: true,
    result: { quoteId: result.id, quoteUuid: uuid?.uuid ?? null, totalCents: result.totalCents },
  };
}

interface QrOrderService {
  receiveQrOrder: (
    req: import('express').Request,
    payload: Record<string, unknown>,
  ) => { ok: true; result: Record<string, unknown> } | { ok: false; error: string };
}

/**
 * Resolve quem vai "assinar" o pedido do cliente no desktop. O payload público não tem
 * usuário; usamos o configurado em `pedido_qr.usuario_responsavel` ou o primeiro usuário
 * ativo com `comandas.manage`. Sem isso, `opened_by`/`added_by` e a auditoria ficariam
 * sem autor — e o serviço de comandas exige um `req.user`.
 */
function resolveQrActor(): { userId: number; actor: ReturnType<typeof impersonate> } | { error: string } {
  const configuredUuid = settingsRepository.get('pedido_qr.usuario_responsavel');
  if (configuredUuid) {
    const configuredId = localIdByUuid('users', configuredUuid);
    if (configuredId) {
      const actor = impersonate(configuredId, 'pedido-qr');
      if (actor) return { userId: configuredId, actor };
    }
  }
  const candidates = db()
    .prepare('SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL ORDER BY id')
    .all() as { id: number }[];
  for (const row of candidates) {
    const actor = impersonate(Number(row.id), 'pedido-qr');
    if (actor?.user.permissions.has('comandas.manage')) return { userId: Number(row.id), actor };
  }
  return { error: 'Nenhum usuário ativo com permissão de comandas para receber o pedido do QR. Configure o responsável em Configurações.' };
}

function handleQrOrder(cmd: PendingCommand): HandlerResult {
  if (!hasService('comandas.qr')) {
    return { ok: false, error: 'O módulo de comandas não está instalado neste computador.' };
  }
  const actor = resolveQrActor();
  if ('error' in actor) return { ok: false, error: actor.error };
  const service = getService<QrOrderService>('comandas.qr');
  try {
    const out = service.receiveQrOrder(actor.actor!, cmd.payload);
    if (!out.ok) return { ok: false, error: out.error };
    return { ok: true, result: out.result };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const HANDLERS: Record<string, (cmd: PendingCommand) => HandlerResult> = {
  'store.quote.create': handleQuoteCreate,
  'finance.receivable.receive': handleReceivableReceive,
  // Pedido público feito no QR da mesa. O desktop aplica e o garçom confirma na tela de
  // Mesas; a cozinha só recebe depois dessa confirmação.
  'comandas.qr.order': handleQrOrder,

  // Comandos de SUPORTE (o painel cloud dispara; não dependem do plano nem de usuário).
  // "Forçar sincronização": agenda um ciclo agora — o resultado real sai no próximo sync.
  'support.sync_now': () => {
    void import('./scheduler').then((m) => m.scheduleSyncSoon());
    return { ok: true, result: { agendado: true } };
  },
  // "Pedir diagnóstico": envia erros/inventário pendentes e devolve o hardware na hora.
  'support.diagnostics': () => {
    void flushTelemetry();
    const inv = getMachineInventory();
    return {
      ok: true,
      result: {
        os: `${inv.os.platform} ${inv.os.release} (${inv.os.arch})`,
        cpu: inv.cpu.model,
        cores: inv.cpu.cores,
        ramGb: inv.memory.totalGb,
        gpu: inv.gpu,
        screen: inv.screen,
        versions: inv.versions,
        collectedAt: inv.collectedAt,
      },
    };
  },
  // "Forçar atualização": baixa a versão nova em silêncio e deixa o instalador rodar quando o
  // Kuruk for fechado (sem reiniciar no meio de uma venda). O download é longo, então confirma o
  // comando na hora — mas com a verdade: "agendado", não "atualizado". O DESFECHO real (versão
  // baixada ou o erro) vai depois para a nuvem por `reportarDesfecho`, senão o painel ficava
  // mostrando sucesso para sempre enquanto a máquina seguia na versão antiga.
  'support.force_update': (cmd) => {
    const estado = getUpdateState();
    if (!estado.suportado) {
      return { ok: false, error: estado.motivo ?? 'Atualização automática indisponível nesta instalação.' };
    }
    void forcarAtualizacaoSilenciosa().then(async (r) => {
      if (r.ok) {
        log.info(`atualização ${r.versao ?? ''} baixada; será instalada ao fechar o Kuruk.`);
        await reportarDesfecho(cmd.id, { ok: true, result: { baixada: r.versao ?? null, agendado: false, instalacao: 'ao fechar o Kuruk' } });
      } else {
        log.error('atualização forçada falhou', { erro: r.error });
        await reportarDesfecho(cmd.id, { ok: false, result: { error: r.error } });
      }
    });
    return { ok: true, result: { agendado: true, acao: 'atualizacao' } };
  },
};

/**
 * Conta à nuvem o desfecho de um comando que respondeu na hora e terminou depois.
 *
 * O `ack` é idempotente de propósito no cloud (`WHERE status = 'pendente'`): reenviar nunca
 * sobrescreve o resultado gravado. Isso é certo para retry de rede, mas deixava o comando de
 * "forçar atualização" marcado como sucesso para sempre, mesmo quando o download falhava — o
 * operador via "atualizado" e a máquina seguia na versão antiga. Aqui a intenção é outra
 * (atualizar o resultado), então vai numa rota própria e sem segurar o ack.
 */
export async function reportarDesfecho(
  commandId: number,
  outcome: { ok: true; result: Record<string, unknown> } | { ok: false; result: { error: string } },
): Promise<boolean> {
  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  if (!base || !auth) return false;
  try {
    const r = await fetch(`${base}/api/commands/${commandId}/outcome`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(outcome.ok ? { status: 'aplicado', result: outcome.result } : { status: 'erro', result: outcome.result }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) log.warn(`desfecho do comando ${commandId} não aceito (HTTP ${r.status}).`);
    return r.ok;
  } catch (e) {
    log.warn(`não foi possível reportar o desfecho do comando ${commandId}: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Aplica UM comando, sem tocar na rede — separado de `drainCommands` para poder ser testado
 * sem subir a nuvem, e para que uma falha de handler nunca vire falha de transporte.
 *
 * Comando de tipo desconhecido vira erro, não fica pendente: uma versão do app mais antiga
 * que a nuvem travaria a fila para sempre, e o celular esperaria sem resposta.
 */
export function applyCommand(cmd: PendingCommand): HandlerResult {
  const handler = HANDLERS[cmd.kind];
  if (!handler) {
    return { ok: false, error: `Esta versão do Kuruk não conhece o comando "${cmd.kind}". Atualize o sistema.` };
  }
  try {
    return handler(cmd);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

let draining = false;

/**
 * Busca os pendentes e aplica. Chamado pelo evento SSE (caminho normal, ~1s depois do
 * celular pedir) e no fim de cada ciclo de sync (rede de segurança, se o canal caiu).
 *
 * A trava `draining` impede que os dois gatilhos rodem juntos e apliquem o mesmo comando
 * duas vezes — o `ack` também é idempotente do lado da nuvem, mas duplicar aqui já teria
 * criado dois orçamentos.
 */
export async function drainCommands(): Promise<{ aplicados: number; erros: number } | null> {
  if (draining) return null;
  const base = cloudBaseUrl();
  const auth = cloudAuthHeaders();
  if (!base || !auth) return null;

  draining = true;
  let aplicados = 0;
  let erros = 0;
  try {
    const r = await fetch(`${base}/api/commands/pending`, {
      // A nuvem usa o machine id para entregar comandos com alvo (ex.: forçar atualização).
      headers: withLegacyBrandHeaders({ ...auth, 'X-Kuruk-Machine-Id': machineId() }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const { commands } = (await r.json()) as { commands: PendingCommand[] };

    for (const cmd of commands) {
      const outcome = applyCommand(cmd);
      if (outcome.ok) aplicados++;
      else erros++;

      await fetch(`${base}/api/commands/${cmd.id}/ack`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(
          outcome.ok ? { status: 'aplicado', result: outcome.result } : { status: 'erro', result: { error: outcome.error } },
        ),
        signal: AbortSignal.timeout(10000),
      }).catch(() => {
        // Sem o ack o comando volta como pendente na próxima rodada. O orçamento já foi
        // criado, então reaplicar duplicaria — por isso a mensagem, para ficar rastreável.
        log.error(`ack não confirmado do comando ${cmd.id}; pode reaplicar.`);
      });
    }
  } catch (e) {
    // Rede instável é esperada: vira aviso, não erro (erro vai para o rastreamento e
    // 32 ocorrências iguais escondiam falhas reais). Erro de lógica segue como erro.
    const err = e as Error & { cause?: unknown };
    const rede = err.name === 'TimeoutError' || err.name === 'AbortError' || err.message === 'fetch failed';
    if (rede) log.warn('sem rede ao buscar comandos:', err.message);
    else log.error('falha ao buscar/aplicar', describeError(err));
    return null;
  } finally {
    draining = false;
  }
  if (aplicados || erros) log.info(`aplicados=${aplicados} erros=${erros}`);
  return { aplicados, erros };
}
