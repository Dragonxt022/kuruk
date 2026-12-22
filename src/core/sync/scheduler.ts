import { settingsRepository } from '../repositories/SettingsRepository';
import { systemRequest } from '../auth/systemContext';
import { runSync } from './engine';
import { drainCommands } from './commands';
import { CloudAuthError } from './client';
import { fetchInbox } from '../messages/service';
import { trySubmitPending, backfillMenuImageSubmissions } from '../catalog/submissionQueue';
import { createLogger, describeError } from '../logger';

const log = createLogger('sync');

/**
 * Ciclo periódico de sincronização.
 *
 * Até aqui o sync só acontecia por clique em "Sincronizar agora" (`POST /api/sync/run`, com
 * permissão `sync.run`) — o comentário na rota registrava que o agendamento ficaria para
 * depois. Passou a ser obrigatório com o Kuruk Web: o painel no celular lê o que a nuvem tem,
 * então sem ciclo automático o dono da loja vê número velho achando que é de agora.
 *
 * `runSync` já se protege sozinho — devolve `{ skipped: true }` quando o plano não inclui
 * nuvem —, então não há checagem de plano duplicada aqui.
 */

const DEFAULT_MINUTES = 3;
/** Janela do agrupamento pós-venda: fechar 20 vendas seguidas dispara UM sync, não 20. */
const DEBOUNCE_MS = 20_000;

let timer: NodeJS.Timeout | null = null;
let debounce: NodeJS.Timeout | null = null;
let running = false;
let failStreak = 0;
let nextAllowedAt = 0;
/** Evita repetir o mesmo aviso de empresa ausente a cada ciclo (ver `tick`). */
let authIssueLogged = false;

function intervalMinutes(): number {
  const raw = settingsRepository.get('sync.intervalo_minutos');
  if (raw == null || raw === '') return DEFAULT_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MINUTES;
  return n;
}

/**
 * Uma rodada por vez. Sem esta trava, uma sincronização lenta (catálogo grande, rede ruim)
 * ainda estaria no ar quando a próxima disparasse, e as duas empurrariam as mesmas linhas
 * sujas — `markSynced` da primeira apagaria o estado que a segunda já tinha lido.
 */
async function tick(motivo: string): Promise<void> {
  if (running) return;
  // Recuo exponencial: com a rede fora (comum em loja com 2G/Wi-Fi ruim) não adianta
  // tentar a cada 3 min nem a cada venda — só gasta CPU/banda e enche o log.
  if (Date.now() < nextAllowedAt) return;
  running = true;
  try {
    const result = await runSync(systemRequest());
    if (failStreak > 0) {
      log.info(`[${motivo}] sync restabelecido após ${failStreak} falha(s) seguida(s).`);
    }
    failStreak = 0;
    nextAllowedAt = 0;
    if (!result.skipped && (result.pushed || result.pulled)) {
      log.info(`[${motivo}] enviados=${result.pushed} recebidos=${result.pulled}`);
    }
    // Rede de segurança do canal de eventos: se ele estiver caído, os pedidos feitos no
    // celular ainda são aplicados aqui, com a latência do ciclo em vez de segundos. Roda
    // mesmo quando o sync foi pulado (plano sem nuvem) porque os comandos de SUPORTE do
    // painel cloud precisam chegar em qualquer plano.
    await drainCommands();
    // Fotos de produto: vincula as que faltam e tenta enviar as pendentes. É o que mantém
    // as miniaturas do cardápio público atualizadas quando o lojista publica/edita um item
    // entre um clique manual de sync e outro. Best-effort: não segura o ciclo.
    try {
      backfillMenuImageSubmissions();
    } catch (e) {
      log.error('erro ao vincular fotos do cardápio', e);
    }
    trySubmitPending().catch((e) => log.error('erro ao enviar fotos pendentes', e));
    // Mensagens do suporte: rede de segurança do canal de eventos. Independe do plano e não
    // bloqueia o tick (uma rede lenta não pode segurar o ciclo).
    void fetchInbox();
    authIssueLogged = false;
  } catch (e) {
    if (e instanceof CloudAuthError) {
      // Empresa excluída/desativada na nuvem (ou chave trocada): não é falha de rede nem
      // bug. O aviso claro fica na tela de licença e o app segue até a validade local —
      // registra uma vez, não a cada ciclo, para não poluir o log.
      if (!authIssueLogged) {
        log.warn(e.message);
        authIssueLogged = true;
      }
    } else {
      authIssueLogged = false;
      // Rede fora do ar é o caso comum e esperado — o próximo ciclo tenta de novo. Só a
      // 1ª falha da sequência vira erro (e vai para o rastreamento); as seguintes são
      // aviso a cada 10ª, senão uma loja offline gerava milhares de "falhou" iguais.
      failStreak++;
      // Com a causa (ECONNRESET, timeout, HTTP 5xx...): só "fetch failed" não ajudava o suporte.
      const msg = describeError(e);
      if (failStreak === 1) log.error(`[${motivo}] falhou`, msg);
      else if (failStreak % 10 === 0) log.warn(`[${motivo}] ainda falhando (${failStreak} seguidas): ${msg}`);
      nextAllowedAt = Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** Math.min(failStreak, 5));
    }
  } finally {
    running = false;
  }
}

/** Chamado no boot, junto dos demais agendadores (core/server.ts). */
export function startSyncScheduler(): void {
  const minutes = intervalMinutes();
  if (minutes <= 0) {
    log.info('ciclo automático desligado (sync.intervalo_minutos = 0).');
    return;
  }
  timer = setInterval(() => void tick('periodico'), minutes * 60_000);
  // unref: um timer pendente não pode segurar o processo vivo no encerramento.
  timer.unref();
  log.info(`ciclo automático a cada ${minutes} min.`);
}

/** Usado ao mudar o intervalo em Configurações, para valer sem reiniciar o app. */
export function restartSyncScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
  startSyncScheduler();
}

/**
 * Gatilho por evento: a venda acabou de ser fechada e a nuvem deveria saber logo, sem esperar
 * o ciclo inteiro. Nunca `await` no caminho do PDV — o caixa não pode ficar esperando a rede
 * (mesmo padrão do sync pós-cardápio em commercial/productsRoutes.ts).
 */
export function scheduleSyncSoon(): void {
  if (intervalMinutes() <= 0) return;
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    void tick('pos-venda');
  }, DEBOUNCE_MS);
  debounce.unref();
}
