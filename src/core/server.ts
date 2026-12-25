import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertAuth } from '../shared/auth';
import { responseEnvelope } from '../shared/responseEnvelope';
import { formatBRL } from '../shared/money';
import { appTimezone } from '../shared/datetime';
import { loadModules, collectMenu, filterModuleMenu } from './modules/loader';
import { startupLocals } from './users/startup';
import type { LoadedModule } from './modules/types';
import { attachUser, requireAuth } from './auth/middleware';
import authRoutes from './auth/routes';
import usersRoutes from './users/routes';
import remoteRoutes from './remote/routes';
import rolesRoutes from './roles/routes';
import auditRoutes from './audit/routes';
import settingsRoutes from './config/routes';
import { getMachinePrefs } from './config/machinePrefs';
import { businessLabelsLocals } from './config/businessLabels';
import { themeColorLocals } from './config/themeColor';
import { homeCardsLocals } from './config/homeCards';
import { stockControlLocals } from './config/stockControl';
import backupRoutes from './backup/routes';
import licenseRoutes from './license/routes';
import syncRoutes from './sync/routes';
import billingRoutes from './billing/routes';
import securityRoutes from './security/routes';
import { startBackupScheduler } from './backup/service';
import { validateLicense, isActivated, refreshLicenseFromCloud, getEntitledModules } from './license/service';
import { activateReleasedModules } from './license/moduleActivation';
import activationRoutes from './license/activationRoutes';
import { productImagesDir, categoryImagesDir, trySubmitPending, backfillMenuImageSubmissions } from './catalog/submissionQueue';
import { companyLogoDir, LOGO_SETTING_KEY } from './config/companyLogo';
import { billAttachmentsDir } from '../modules/finance/attachments';
import { examFilesDir } from '../modules/odonto/examFiles';
import { customerImagesDir, legacyPatientPhotosDir } from './config/customerPhoto';
import { getSqlite } from './database/connection';
import { registerSyncTables } from './sync/registry';
import { startSyncScheduler } from './sync/scheduler';
import { startMenuPublisherScheduler } from './menu/publisher';
import { startEventChannel } from './sync/events';
import capabilitiesRoutes from './capabilities/routes';
import onboardingRoutes from './onboarding/routes';
import supportRoutes from './support/routes';
import { listDevDocs, renderDevDoc } from './devdocs/service';
import aiRoutes from './ai/routes';
import updaterRoutes from './updater/routes';
import tipsRoutes from './tips/routes';
import messagesRoutes from './messages/routes';
import readyAlertRoutes from './ready-alerts/routes';
import { fetchInbox } from './messages/service';
import recoveryRoutes from './recovery/routes';
import { defaultIconHelpers, getIconHelpers } from './icons/service';
import { purgeOldChallenges } from './recovery/service';
import { purgeExpiredSessions } from './auth/service';
import { pruneAuditLogs } from './audit/service';
import { createLogger } from './logger';
import { recordError } from './telemetry/service';
import { compression } from './http/compression';

// Um logger por assunto, e não um genérico "server": é o que faz `[backup]`, `[license]`
// e `[http]` continuarem separáveis no arquivo de log quando o suporte for procurar.
const logLicenca = createLogger('license');
const logCatalogo = createLogger('submit');
const logRecuperacao = createLogger('recovery');
const logSessoes = createLogger('sessions');
const logAuditoria = createLogger('auditoria');
const logHttp = createLogger('http');

/** Revalidação periódica (fora do boot/sync manual): sem isso, a trava de máquina e a
 * situação da empresa na nuvem só se autocorrigem se o usuário reiniciar o app ou clicar
 * em "Sincronizar agora". */
function startLicenseRevalidationScheduler(): NodeJS.Timeout {
  const check = () => {
    refreshLicenseFromCloud().catch((e) => logLicenca.error('falha na revalidação', e));
  };
  // Uma passada logo depois do boot, além do ciclo de 4h. É por ela que o segredo do
  // resgate de senha chega em instalação já existente (e em plano que não sincroniza, como
  // o prata) — esperar as 4h significaria uma janela em que "esqueci minha senha" não
  // funciona. 20s para não disputar rede com o boot; `unref` para não segurar o processo.
  setTimeout(check, 20_000).unref?.();
  const timer = setInterval(check, 4 * 3600e3); // a cada 4h
  timer.unref();
  return timer;
}

/**
 * Sessões vencidas: limpa no boot e a cada 12h.
 *
 * Nada de sessão expirada tinha prazo de validade em DISCO — `userFromToken` já recusava
 * o token, mas a linha ficava lá para sempre, porque só `logout` apagava e ninguém sai do
 * PDV pelo botão "sair". Em uma instalação de um ano isso é uma tabela com dezenas de
 * milhares de tokens inúteis, todos legíveis por quem alcançar o arquivo do banco.
 *
 * `unref` para o timer não segurar o processo no encerramento — mesma escolha do
 * revalidador de licença acima.
 */
function startSessionPurgeScheduler(): NodeJS.Timeout {
  const limpar = () => {
    try {
      const removidas = purgeExpiredSessions();
      if (removidas > 0) logSessoes.info(`${removidas} sessão(ões) vencida(s) removida(s).`);
    } catch (e) {
      logSessoes.error('falha ao limpar sessões vencidas', e);
    }
  };
  limpar();
  const timer = setInterval(limpar, 12 * 3600e3);
  timer.unref();
  return timer;
}

/**
 * Retenção da trilha de auditoria: sem isto a tabela `audit_logs` cresce para sempre (com
 * antes/depois em JSON) e vira dezenas de GB num cliente antigo. Roda no boot e a cada 24h.
 * `unref` para não segurar o processo no encerramento.
 */
function startAuditRetentionScheduler(): NodeJS.Timeout {
  const limpar = () => {
    try {
      const removidos = pruneAuditLogs();
      if (removidos > 0) logAuditoria.info(`${removidos} registro(s) de auditoria antigo(s) removido(s).`);
    } catch (e) {
      logAuditoria.error('falha ao aplicar a retenção da auditoria', e);
    }
  };
  limpar();
  const timer = setInterval(limpar, 24 * 3600e3);
  timer.unref();
  return timer;
}

/**
 * Deixa a logo do lojista disponível para o `nav` em toda página renderizada.
 *
 * Lido a cada requisição de página, e não cacheado em `app.locals` no boot: `settings`
 * SINCRONIZA entre as máquinas da loja, então a logo pode mudar sem que este processo
 * tenha feito nada — com cache de boot, o segundo computador só descobriria a troca no
 * próximo reinício. É um SELECT por chave única, e só em requisição que vira HTML (o
 * filtro abaixo tira /api e /uploads, que são a maioria do volume).
 */
function logoDaEmpresa(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
    next();
    return;
  }
  try {
    const linha = getSqlite()
      .prepare('SELECT value FROM settings WHERE key = ? AND deleted_at IS NULL')
      .get(LOGO_SETTING_KEY) as { value: string | null } | undefined;
    res.locals.empresaLogoUrl = linha?.value || null;
  } catch {
    // Banco ainda sem a tabela (instalação nova, antes das migrations): sem logo, e a
    // página renderiza com a marca do Kuruk em vez de estourar.
    res.locals.empresaLogoUrl = null;
  }
  next();
}

/**
 * Pacote de ícones (Configurações › Interface) para esta página.
 *
 * Mesma razão do `logoDaEmpresa`: a escolha mora em `settings`, que SINCRONIZA entre as
 * máquinas — então precisa ser lida a cada requisição de página, não cacheada no boot, para
 * uma troca feita em outro terminal aparecer aqui sem reiniciar. Só requisição que vira HTML
 * (o filtro tira /api e /uploads). O mapa em si fica em cache por pacote no serviço, então
 * isto custa um SELECT por chave única + um lookup.
 */
function iconPackLocals(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
    next();
    return;
  }
  try {
    const icones = getIconHelpers();
    res.locals.svgIcon = icones.svgIcon;
    res.locals.svgIconMapJson = icones.mapJson;
  } catch {
    // Banco sem a tabela (instalação nova): vale o pacote padrão de app.locals.
  }
  next();
}

/** Ativação obrigatória: sem isso, nenhuma rota (exceto a própria tela de ativação) responde. */
function requireActivation(req: Request, res: Response, next: NextFunction): void {
  if (isActivated()) {
    next();
    return;
  }
  if (req.path.startsWith('/api/')) {
    res.status(403).json({ error: 'not_activated' });
    return;
  }
  res.redirect('/ativacao');
}

export interface KurukServer {
  app: Express;
  modules: LoadedModule[];
}

/** Página protegida por permissão: sem permissão → volta para a home. */
function page(view: string, permission?: string) {
  return (req: Request, res: Response, _next: NextFunction) => {
    if (permission) {
      assertAuth(req);
      if (!req.user.permissions.has(permission)) return res.redirect('/');
    }
    res.render(view, { user: req.user });
  };
}

/** Cria a API local (Express 5) + views EJS e carrega os módulos via manifesto. */
export async function createServer(): Promise<KurukServer> {
  const app = express();
  // Relativo a __dirname (não process.cwd()): dev resolve para src/views|public; app
  // empacotado resolve para dist/views|public (ver scripts/copy-build-assets.js).
  const coreViews = path.resolve(__dirname, '..', 'views');

  app.set('view engine', 'ejs');
  app.set('views', coreViews);

  // Disponível em toda view (app.locals é mesclado automaticamente pelo EJS) — evita
  // número de versão hardcoded e divergente em cada tela que precisa exibi-lo.
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { version: string };
  app.locals.appVersion = pkg.version;

  // Modo leve é por máquina (machinePrefs), não por empresa. Entra em app.locals para o
  // partial `theme-init` estampar `data-lite` no <html> junto com tema e layout — antes de
  // qualquer CSS pintar, sem piscar a interface pesada primeiro.
  app.locals.modoLeve = getMachinePrefs().modoLeve;

  // Logo do lojista no cabeçalho — ver o middleware `logoDaEmpresa` mais abaixo.
  app.locals.empresaLogoUrl = null;

  // Valor de reserva do nonce da CSP. Toda requisição HTTP recebe o seu em `res.locals`
  // (que tem precedência sobre `app.locals`) — este aqui só existe para `app.render()`
  // fora de uma requisição, onde não há resposta, nem CSP, nem `res.locals`: sem ele a
  // view estoura em "cspNonce is not defined" em vez de renderizar.
  app.locals.cspNonce = '';

  // Helper EJS: SVG inline dos ícones. O pacote escolhido (Configurações › Interface) é
  // resolvido por requisição em `iconPackLocals`, abaixo; aqui fica o conjunto PADRÃO, que
  // vale para renderizações fora de uma requisição (onde não há `res.locals`).
  const iconesPadrao = defaultIconHelpers();
  app.locals.svgIcon = iconesPadrao.svgIcon;
  app.locals.svgIconMapJson = iconesPadrao.mapJson;

  // Dinheiro nas views renderizadas no servidor (cupom, orçamento, carnê, relatório de
  // caixa, DRE impresso). Cada uma dessas telas trazia a própria cópia de `brl()` — e
  // duas delas tinham divergido, imprimindo "R$ 1234,56" sem o separador de milhar
  // enquanto o resto do sistema imprimia "R$ 1.234,56". Passa a existir uma implementação
  // só, a `formatBRL` de shared/money, que já é coberta por testes.
  app.locals.brl = (cents: number | null | undefined) => formatBRL(cents ?? 0);
  // Quantidade com vírgula, igual ao `window.fmtQty` das telas: "2.124 kg" parece dois mil.
  app.locals.fmtQty = (qty: unknown) => String(Math.round(Number(qty ?? 0) * 1000) / 1000).replace('.', ',');

  // Fuso da máquina (de quem está usando), para as views de impressão formatarem data/hora
  // no lugar certo — ver shared/datetime.ts.
  app.locals.appTimezone = appTimezone();

  // Logging de requisições HTTP
  app.use(morgan('dev'));

  // Security headers (Helmet) — CSP desligado para compatibilidade com Alpine.js CDN
  // Nonce por requisição: é o que permite ligar a CSP sem reescrever os ~53 blocos de
  // <script> inline das telas. Cada resposta ganha um valor novo, e só as tags que o
  // carimbam executam — um <script> que entre pelo nome de um produto (XSS armazenado)
  // não tem como adivinhá-lo.
  app.use((_req, res, next) => {
    res.locals.cspNonce = randomBytes(16).toString('base64');
    next();
  });

  app.use(
    helmet({
      /**
       * CSP estava DESLIGADA com o comentário "compatibilidade com Alpine.js CDN" — só que
       * o Alpine é servido local (`src/public/vendor/alpine.min.js`) desde que o projeto
       * deixou de usar CDN. O motivo tinha deixado de existir; a porta continuou aberta.
       *
       * `'unsafe-eval'` fica: o Alpine avalia `x-data`/`x-text` com `new Function`, e a
       * alternativa (build CSP-friendly) obrigaria a reescrever toda expressão de toda
       * tela. Mesmo assim a política vale muito: `script-src` com nonce recusa script
       * INJETADO, `connect-src 'self'` corta o caminho de exfiltrar dados da loja para
       * outro servidor, e `object-src 'none'`/`frame-ancestors 'none'` fecham plugin e
       * clickjacking.
       */
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            (_req, res) => `'nonce-${(res as Response).locals.cspNonce}'`,
            "'unsafe-eval'", // exigido pelo avaliador de expressões do Alpine
          ],
          // Estilo inline é usado à vontade nas telas (atributos `style=` e blocos
          // <style> por página). Não é vetor de execução de código, e o ganho de fechar
          // aqui não paga o risco de quebrar layout em telas que ninguém revisaria.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'], // fotos em base64 e QR gerados como data:
          // O fallback de "tela acesa" no http:// da rede local toca um vídeo mudo
          // embutido como data: (ver public/js/keep-awake.js). Sem esta diretiva o
          // default-src 'self' bloquearia a mídia e o tablet apagaria a tela.
          mediaSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Limite maior que o padrão (100kb): fotos de produto viajam como base64 no corpo JSON
  // (ver modules/commercial/routes.ts) — servidor local/Electron, não exposto à internet.
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  // Compressão: no acesso pela rede local o corpo do PDV (~170 KB) e o app.css (~220 KB)
  // viajam comprimidos. Fica ANTES do static para valer também nos arquivos públicos.
  app.use(compression());

  // Imagens/áudio públicos têm nome fixo e raramente mudam: guardar uma semana evita
  // rebaixar tudo a cada navegação no celular. CSS/JS ficam com revalidação (ETag), para
  // uma atualização do Kuruk aparecer sem o lojista precisar limpar o cache do navegador.
  app.use(
    express.static(path.resolve(__dirname, '..', 'public'), {
      setHeaders: (res, filePath) => {
        if (/\.(?:png|jpe?g|webp|avif|gif|svg|ico|mp3|woff2?)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
        }
      },
    }),
  );

  // Uploads usam nome aleatório (UUID) por arquivo: trocar a imagem gera outra URL, então
  // o cache longo não mostra foto antiga.
  const uploadCache = { maxAge: '365d', immutable: true } as const;
  app.use('/uploads/products', express.static(productImagesDir(), uploadCache));
  app.use('/uploads/categories', express.static(categoryImagesDir(), uploadCache));
  app.use('/uploads/company', express.static(companyLogoDir(), uploadCache));
  app.use('/uploads/bills', express.static(billAttachmentsDir(), uploadCache));
  // Exames e imagens do Kuruk Odonto (radiografia, tomografia, fotografia clínica).
  app.use('/uploads/odonto-exams', express.static(examFilesDir(), uploadCache));
  // Foto de identificação do cliente (o paciente do Odonto lê a mesma foto).
  app.use('/uploads/customers', express.static(customerImagesDir(), uploadCache));
  // Fotos legadas gravadas pelo Odonto antes da migração para `customers`.
  app.use('/uploads/odonto-patients', express.static(legacyPatientPhotosDir(), uploadCache));

  // Cor de destaque da empresa: entra em res.locals já aqui para valer na tela de ativação
  // e no login, antes de qualquer rota autenticada.
  app.use(themeColorLocals);
  // Ordem/visibilidade dos cards da tela inicial: preferência da empresa em `settings`, pelo
  // mesmo motivo da cor — precisa valer também no navegador (outro aparelho), não só nesta máquina.
  app.use(homeCardsLocals);
  // Chave geral do controle de quantidade (Configurações › Estoque). As telas usam
  // `window.KURUK_ESTOQUE_ATIVO` para esconder saldo/alerta quando ela está desligada.
  app.use(stockControlLocals);

  // Envelope de resposta padronizado: { success, data/error } em todas as rotas JSON
  app.use(responseEnvelope);

  // Health check e tela de ativação: alcançáveis mesmo numa instalação ainda não
  // ativada (é o próprio propósito da tela). O gate abaixo bloqueia todo o resto.
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'kuruk', ts: new Date().toISOString() });
  });
  // Tela "Sem conexão com o caixa": os aparelhos baixam e guardam (public/sw.js e
  // public/js/sem-conexao.js). Não tem dado da loja, por isso fica antes do login.
  app.get('/offline.html', (_req, res) => {
    res.render('erro', { tipo: 'offline' });
  });
  app.use(activationRoutes);
  app.use(requireActivation);

  app.use(attachUser);
  app.use(filterModuleMenu);
  // Abertura personalizada por usuário (módulo + tela cheia). Depende do menu já
  // filtrado por plano/capability acima. O `theme-init` de cada página lê o resultado.
  app.use(startupLocals);
  // Rótulos da empresa (ex.: chamar o módulo de comandas de "Balcão") — depois de
  // filterModuleMenu, que preenche res.locals.moduleMenu.
  app.use(businessLabelsLocals);
  app.use(logoDaEmpresa);
  app.use(iconPackLocals);

  // Rotas públicas
  app.use('/api/auth', authRoutes);
  // Resgate de senha: pública pelo mesmo motivo do primeiro acesso — quem esqueceu a senha
  // não tem sessão para autenticar. A guarda é o código que só o suporte gera.
  app.use('/api/recovery', recoveryRoutes);
  app.get('/login', (_req, res) => {
    res.redirect('/?login=1');
  });

  // API do Core (auth + RBAC por rota)
  app.use('/api/users', requireAuth, usersRoutes);
  // Acesso pelo celular (Kuruk Web): concessão/revogação por usuário. Fora de `usersRoutes`
  // porque conversa com a nuvem e tem permissão própria (`users.remote.manage`).
  app.use('/api/remote', requireAuth, remoteRoutes);
  app.use('/api/roles', requireAuth, rolesRoutes);
  app.use('/api/audit', requireAuth, auditRoutes);
  app.use('/api/settings', requireAuth, settingsRoutes);
  // KURUK IA: configuração e teste; o servidor local é quem fala com o Kuruk Web.
  app.use('/api/ai', requireAuth, aiRoutes);
  app.use('/api/backup', requireAuth, backupRoutes);
  app.use('/api/license', requireAuth, licenseRoutes);
  app.use('/api/sync', requireAuth, syncRoutes);
  app.use('/api/billing', requireAuth, billingRoutes);
  app.use('/api/security', requireAuth, securityRoutes);
  app.use('/api/core/capabilities', requireAuth, capabilitiesRoutes);
  app.use('/api/onboarding', requireAuth, onboardingRoutes);
  app.use('/api/support', requireAuth, supportRoutes);
  app.use('/api/updates', requireAuth, updaterRoutes);
  // Dicas contextuais de uso: conteúdo e "já vi" por usuário, tudo local (funciona offline).
  app.use('/api/tips', requireAuth, tipsRoutes);
  // Central de mensagens (suporte -> loja): qualquer usuário lê; o estado é por usuário.
  app.use('/api/messages', requireAuth, messagesRoutes);
  // Avisos de "pedido pronto" para quem está fora da tela da cozinha/mesas. O SSE fica
  // disponível em todas as páginas (partial ready-alerts, incluído pelo nav).
  app.use('/api/ready-alerts', requireAuth, readyAlertRoutes);

  // Páginas do Core
  app.get('/', page('home'));
  app.get('/notificacoes', requireAuth, page('notifications'));
  app.get('/admin/usuarios', requireAuth, page('users', 'users.view'));
  app.get('/admin/cargos', requireAuth, page('roles', 'roles.view'));
  app.get('/admin/auditoria', requireAuth, page('audit', 'audit.view'));
  app.get('/admin/backup', requireAuth, page('backup', 'backup.view'));
  app.get('/admin/configuracoes', requireAuth, page('settings', 'settings.view'));
  app.get('/admin/cobrancas', requireAuth, page('billing', 'billing.view'));
  app.get('/admin/integracoes', requireAuth, (req: Request, res: Response) => {
    assertAuth(req);
    const canManageMd = req.user.permissions.has('maisdelivery.settings.manage');
    const canOrders = req.user.permissions.has('maisdelivery.orders.view');
    const canCheckPay = req.user.permissions.has('kurukpay.settings.view');
    if (!canManageMd && !canOrders && !canCheckPay && !req.user.permissions.has('settings.view')) {
      res.redirect('/');
      return;
    }
    res.render('integrations', {
      user: req.user,
      canManageMd,
      canCheckMd: canManageMd,
      canOrders,
      canCheckPay,
    });
  });
  app.get('/admin/recursos', requireAuth, page('recursos', 'settings.capabilities.edit'));

  // Documentação técnica (regras de negócio por módulo). Só quem tem `dev.docs.view` —
  // por padrão, apenas o Administrador. Renderiza os .md de src/docs/dev.
  app.get('/admin/documentacao', requireAuth, (req: Request, res: Response) => {
    assertAuth(req);
    if (!req.user.permissions.has('dev.docs.view')) return res.redirect('/');
    const docs = listDevDocs();
    const requested = typeof req.query.doc === 'string' ? req.query.doc : '';
    // Sem documento pedido, abre o índice; se não existir, o primeiro da lista.
    const current = renderDevDoc(requested || 'index')
      ?? (docs[0] ? renderDevDoc(docs[0].slug) : null)
      ?? { slug: '', title: 'Documentação', summary: null, html: '<p>Nenhum documento disponível.</p>' };
    res.render('devdocs', { user: req.user, docs, current });
  });

  // Módulos: API (/api/<id>) e páginas (/app/<id>) exigem autenticação por padrão
  app.use('/api', requireAuth);
  app.use('/app', requireAuth);

  // Erros do front-end (renderer) chegam aqui e viram telemetria — o CSP só deixa o
  // navegador falar com a própria origem, então o renderer não chama o cloud direto.
  app.post('/api/telemetry/client-error', (req: Request, res: Response) => {
    const body = req.body as { message?: unknown; stack?: unknown; source?: unknown; line?: unknown; column?: unknown } | undefined;
    const message = typeof body?.message === 'string' ? body.message.slice(0, 2000) : 'erro no front-end';
    const stack = typeof body?.stack === 'string' ? body.stack.slice(0, 20_000) : undefined;
    recordError('renderer', message, {
      stack,
      source: typeof body?.source === 'string' ? body.source.slice(0, 300) : undefined,
      line: body?.line,
      column: body?.column,
    });
    res.json({ ok: true });
  });

  const modules = await loadModules(app);

  // Views dos módulos entram no lookup do EJS; menu dos manifestos vai para as views
  const moduleViews = modules.map((m) => m.viewsDir).filter((v): v is string => !!v);
  app.set('views', [coreViews, ...moduleViews]);
  app.locals.moduleMenu = collectMenu(modules);
  // id → nome legível do módulo, para telas que agrupam por módulo (ex.: Recursos)
  // não precisarem exibir o id cru ('commercial') para o lojista.
  app.locals.moduleNamesJson = JSON.stringify(
    Object.fromEntries(modules.map((m) => [m.manifest.id, m.manifest.name])),
  );

  // Módulo liberado no painel liga sozinho (inclusive os que já estavam liberados e parados).
  activateReleasedModules(getEntitledModules());

  // Tabelas sincronizáveis do Core
  registerSyncTables('core', [{ table: 'capabilities' }]);


  // Licença (não trava o boot) e backup diário às 23:00
  const lic = validateLicense();
  logLicenca.info(`${lic.status}: ${lic.message}`);
  startBackupScheduler();
  startLicenseRevalidationScheduler();
  // Sync periódico: o painel do Kuruk Web lê o que a nuvem tem, então parar de depender do
  // clique manual em "Sincronizar agora" é pré-requisito para o dado no celular ser atual.
  startSyncScheduler();
  // Menu público do pedido via QR: o Trial não tem sync, então o snapshot sai por uma
  // rota própria. O ciclo de 45s cobre mudanças de produto/categoria/complemento.
  startMenuPublisherScheduler();
  // Canal de eventos: encurta de minutos para segundos a confirmação de um orçamento feito
  // no celular. O ciclo acima continua sendo a rede de segurança se o canal cair.
  startEventChannel();
  // Fotos de produto pendentes de envio ao banco de imagens do Cloud (best-effort, não trava o boot).
  // Antes do envio, vincula as fotos de quem já está publicado no cardápio: fotos escolhidas
  // pelo autofill/catálogo nunca passaram pela fila e a página pública ficava sem miniatura.
  try {
    backfillMenuImageSubmissions();
  } catch (e) {
    logCatalogo.error('erro ao vincular fotos do cardápio', e);
  }
  trySubmitPending().catch((e) => logCatalogo.error('erro ao enviar fotos pendentes', e));
  // Mensagens do suporte: primeira busca no boot; o ciclo de sync e o evento SSE atualizam depois.
  fetchInbox().catch((e) => logCatalogo.error('erro ao buscar mensagens', e));
  // Desafios de resgate vencidos não servem para nada depois; limpa no boot.
  try {
    purgeOldChallenges();
  } catch (e) {
    logRecuperacao.error('falha ao limpar desafios antigos', e);
  }
  startSessionPurgeScheduler();
  startAuditRetentionScheduler();

  // Endereço que não existe: página em português em vez do "Cannot GET" do Express.
  app.use((req: Request, res: Response) => {
    if (querPagina(req)) res.status(404).render('erro', { tipo: 'nao-encontrada' });
    else res.status(404).json({ error: 'Endereço não encontrado.' });
  });

  // Error handler global (deve ser o ÚLTIMO middleware)
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    logHttp.error('erro não tratado numa rota', err);
    recordError('http', err.message || 'erro não tratado numa rota', err);
    if (res.headersSent) { next(err); return; }
    if (querPagina(req)) res.status(500).render('erro', { tipo: 'servidor' });
    else res.status(500).json({ error: 'Erro interno do servidor.' });
  });

  return { app, modules };
}

/** Navegação do navegador (quer HTML), e não chamada de API, imagem ou script. */
function querPagina(req: Request): boolean {
  return req.method === 'GET' && !req.originalUrl.startsWith('/api/') && req.accepts(['json', 'html']) === 'html';
}
