import 'dotenv/config';
import './legacyEnv';
import path from 'node:path';
import { legacyHeaderAliases } from './legacyHeaders';
import express from 'express';
import { getPool } from './db';
import syncRoutes from './routes/sync';
import licenseRoutes from './routes/license';
import backupRoutes from './routes/backup';
import fiscalRoutes from './routes/fiscal';
import billingRoutes from './routes/billing';
import catalogRoutes from './routes/catalog';
import { router as menuPublishRoutes } from './routes/menuPublish';
import { orderPage as orderPageRoutes, orderApi as orderApiRoutes } from './routes/orderPublic';
import themeRoutes from './routes/themes';
import messageRoutes from './routes/messages';
import adminRoutes from './routes/admin';
import maisdeliveryRoutes from './routes/maisdelivery';
import adminMessagesRoutes from './routes/adminMessages';
import blogRoutes from './routes/blog';
import adminBlogRoutes from './routes/adminBlog';
import { startBlogJobs } from './blog';
import discoveryRoutes from './routes/discovery';
import wikiRoutes from './routes/wiki';
import landingRoutes from './routes/landing';
import loginRoutes from './routes/login';
import supportRoutes from './routes/support';
import menuRoutes from './routes/menu';
import mobileGrantsRoutes from './routes/mobileGrants';
import { mobileSide as mobileCommandsRoutes, desktopSide as desktopCommandsRoutes } from './routes/mobileCommands';
import mobileAppRoutes from './routes/mobileApp';
import quotePublicRoutes from './routes/quotePublic';
import telemetryRoutes, { startTelemetryRetention } from './routes/telemetry';
import adminReadApiRoutes from './routes/adminApi';
import aiRoutes from './routes/ai';
import affiliateRoutes from './routes/affiliate';
import webhookRoutes from './routes/webhooks';
import publicPayRoutes from './routes/payPublic';
import paymentRoutes from './routes/payments';
import payRoutes from './routes/pay';
import payMobileRoutes from './routes/payMobile';
import payAdminRoutes from './routes/payAdmin';
import payOAuthPublicRoutes from './routes/payOAuthPublic';
import planRoutes, { publicPlanSealsRouter } from './routes/plans';
import usageRoutes from './routes/usage';
import contractRoutes from './routes/contracts';
import { adminSubscriptionsRouter, publicSubscriptionsRouter } from './routes/subscriptions';
import { purgeExpiredAdminSessions, purgeExpiredPasswordResets } from './adminAuth';
import { purgeExpiredAffiliateSessions } from './affiliateAuth';
import { fmtDateBr, fmtDateTimeBr } from './format';
import { MAX_CONTRACT_PDF_BYTES } from './contracts';
import { loadPlanCatalog } from './plans';

const PORT = Number(process.env.CLOUD_PORT ?? 4000);

/**
 * Retenção de dados operacionais que crescem para sempre. Os comandos do Kuruk Web ficam só
 * como histórico do que já foi aplicado; sem limpeza a tabela vira lixo de anos. Roda no
 * boot e a cada 24h. (Os relatórios de erro têm retenção própria em routes/telemetry.ts.)
 */
function startDataRetention(): NodeJS.Timeout {
  const run = async () => {
    try {
      const [res] = await getPool().query(
        "DELETE FROM company_commands WHERE status <> 'pendente' AND applied_at < (NOW() - INTERVAL 30 DAY)",
      );
      const removidos = (res as { affectedRows?: number }).affectedRows ?? 0;
      if (removidos > 0) console.log(`[retention] ${removidos} comando(s) antigo(s) removido(s).`);
      // Cache da busca de imagens vencido: não precisa ficar ocupando espaço.
      await getPool().query('DELETE FROM catalog_search_cache WHERE expires_at < NOW()');
      // Cliques antigos do instalador (tabela legada, anterior ao formulário): 180 dias.
      await getPool().query('DELETE FROM installer_downloads WHERE created_at < (NOW(3) - INTERVAL 180 DAY)');
    } catch (e) {
      console.error('[retention] falha ao limpar comandos antigos:', e);
    }
  };
  void run();
  const timer = setInterval(run, 24 * 3600e3);
  timer.unref?.();
  return timer;
}

/**
 * Encerra chamados parados: se o cliente não escreve nada por 2h, o atendimento fecha sozinho.
 * Evita ticket aberto para sempre e some com a "conversa fantasma" da IA. Roda a cada 5 min.
 */
function startSupportAutoClose(): NodeJS.Timeout {
  const IDLE_HOURS = 2;
  const run = async () => {
    try {
      const [res] = await getPool().query(
        `UPDATE support_tickets SET status = 'fechado'
          WHERE status = 'aberto' AND last_message_at < (NOW(3) - INTERVAL ? HOUR)`,
        [IDLE_HOURS],
      );
      const n = (res as { affectedRows?: number }).affectedRows ?? 0;
      if (n > 0) console.log(`[support] ${n} chamado(s) encerrado(s) por inatividade (${IDLE_HOURS}h).`);
    } catch (e) {
      console.error('[support] falha ao encerrar chamados inativos:', e);
    }
  };
  void run();
  const timer = setInterval(run, 5 * 60e3);
  timer.unref?.();
  return timer;
}

export function jsonScript(v: unknown): string {
  return (JSON.stringify(v) ?? 'null')
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function createCloudServer() {
  const app = express();
  // Planos (tabela `plans`) + preços/promoções configuráveis pelo painel: carrega em
  // segundo plano; o catálogo mantém os valores legados até a primeira leitura terminar.
  void loadPlanCatalog();
  app.set('view engine', 'ejs');
  app.set('views', path.resolve(__dirname, 'views'));
  // Dados do servidor dentro de <script>: um "</script>" no texto (ex.: página de erro guardada
  // na telemetria) fecharia a tag, quebrando a tela e abrindo caminho para código injetado.
  app.locals.jsonScript = jsonScript;
  app.use(express.static(path.resolve(__dirname, 'public')));
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true }));
  // Clientes anteriores ao rebrand ainda mandam X-Kivo-*; copia para X-Kuruk-*.
  app.use(legacyHeaderAliases);
  // Helpers de data/hora disponíveis em toda view renderizada no servidor (formato BR).
  app.use((_req, res, next) => {
    res.locals.fmtDateBr = fmtDateBr;
    res.locals.fmtDateTimeBr = fmtDateTimeBr;
    // Limite do PDF de contrato: a mesma conta vale para toda tela que aceita o anexo.
    res.locals.maxPdfMb = Math.round(MAX_CONTRACT_PDF_BYTES / 1048576);
    next();
  });
  app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'kuruk-cloud' }));
  // Página pública de pagamento da assinatura: é o link que o lojista manda ao cliente
  // (WhatsApp/e-mail). Fica antes da landing porque `/pagar/<token>` não é página do site.
  app.use('/pagar', publicPayRoutes);
  // Página pública da assinatura recorrente (link enviado ao cliente para autorizar o cartão).
  app.use('/', publicSubscriptionsRouter);
  // Retorno público do OAuth do Kuruk Pay (a configuração em si fica em /m/pay e /admin/pay).
  app.use('/pay', payOAuthPublicRoutes);
  // Selos personalizados dos planos (imagem pública, consumida pelo app e pela assinatura).
  app.use('/', publicPlanSealsRouter);
  // Tela única de login (admin x afiliado): o controller decide o destino pelo usuário/senha.
  app.use('/', loginRoutes);
  app.use('/', landingRoutes);
  app.use('/', discoveryRoutes);
  app.use('/wiki', wikiRoutes);
  app.use('/novidades', blogRoutes);
  app.use('/cardapio', menuRoutes);
  app.use('/api/sync', syncRoutes);
  app.use('/api/license', licenseRoutes);
  app.use('/api/backup', backupRoutes);
  app.use('/api/billing', billingRoutes);
  app.use('/api/fiscal', fiscalRoutes);
  app.use('/api/catalog', catalogRoutes);
  // Pedido pela mesa via QR: o app local publica o menu/tokens (trial + Diamante) e o
  // celular do cliente usa a página pública + API sem login (token da mesa).
  app.use('/api/menu', menuPublishRoutes);
  app.use('/pedido', orderPageRoutes);
  app.use('/api/pedido', orderApiRoutes);
  // Loja de temas (pacotes de ícones): o servidor local do desktop chama com as credenciais
  // de licença da empresa.
  app.use('/api/themes', themeRoutes);
  // Central de mensagens: o servidor local busca a caixa de entrada e a imagem de destaque
  // com as credenciais de licença (o navegador não fala com a nuvem — a CSP do app é 'self').
  app.use('/api/messages', messageRoutes);
  // Kuruk Web. As concessões e a fila vista pelo celular vivem em /api/mobile (cookie de
  // acesso); o lado do desktop fica em /api/commands (credenciais de licença).
  app.use('/api/mobile', mobileGrantsRoutes);
  app.use('/api/mobile', mobileCommandsRoutes);
  app.use('/api/commands', desktopCommandsRoutes);
  // Kuruk Pay: maquininha Point da conta Mercado Pago do lojista (produto separado da
  // assinatura). A API usa a licença; o callback do OAuth é público e casa pelo `state`.
  app.use('/api/pay', payRoutes);
  // A configuração no celular fica ANTES do router do painel `/m` (que captura `/`).
  app.use('/m/pay', payMobileRoutes);
  app.use('/m', mobileAppRoutes);
  // Página do orçamento que o CLIENTE da loja abre pelo link do WhatsApp. Fora de `/m`
  // porque é pública — `/m` inteiro exige o cookie de acesso do lojista.
  app.use('/', quotePublicRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/telemetry', telemetryRoutes);
  // Leitura para o suporte (erros dos clientes) por token próprio, sem sessão do painel.
  app.use('/api/admin', adminReadApiRoutes);
  // KURUK IA: o app local manda a requisição com as credenciais de licença e o cloud
  // encaminha para o Ollama local da VPS (OLLAMA_URL).
  app.use('/api/ai', aiRoutes);
  // Credenciais da sede do Mais Delivery para as instalações locais (autenticado por
  // licença). Vive fora de /admin de propósito: o Kuruk chama /api/maisdelivery direto.
  app.use('/api/maisdelivery', maisdeliveryRoutes);
  // Webhook do gateway de pagamento (Mercado Pago). Público de propósito: quem autentica é a
  // assinatura HMAC do Mercado Pago, e o status é sempre reconferido na API deles — a
  // notificação, sozinha, não marca cobrança como paga (ver routes/webhooks.ts).
  app.use('/api/webhooks', webhookRoutes);
  // Portal do afiliado (representante): login próprio e visão restrita às indicações dele.
  app.use('/afiliado', affiliateRoutes);
  app.use('/admin/messages', adminMessagesRoutes);
  app.use('/admin/blog', adminBlogRoutes);
  // Kuruk Pay: credenciais do aplicativo e contas conectadas pelas empresas.
  app.use('/admin', payAdminRoutes);
  app.use('/admin', adminRoutes);
  // Preços e promoções dos planos (catálogo consumido pelo app e pela landing).
  app.use('/admin', planRoutes);
  // Uso real do sistema por empresa (sync, horários, módulos e dispositivos).
  app.use('/admin', usageRoutes);
  // Assinaturas recorrentes (Mercado Pago Assinaturas): painel e criação por empresa.
  app.use('/admin', adminSubscriptionsRouter);
  // Credenciais do gateway de pagamento e geração de Pix/boleto/cartão por cobrança.
  app.use('/admin', paymentRoutes);
  // Contratos: número, prazo, PDF assinado e o bloco de parcelas que sai de uma vez.
  app.use('/admin', contractRoutes);

  // Middleware de erro global: captura falhas de conexão com o banco de dados
  // e exibe uma página amigável com instruções em português.
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err && 'message' in err && /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH/.test(err.message)) {
      console.error('[DB] Erro de conexão:', err.message);
      res.status(503).render('db-error');
      return;
    }
    console.error('[SERVER]', err);
    res.status(500).send('Erro interno do servidor.');
  });

  return app;
}

if (require.main === module) {
  const app = createCloudServer();
  startTelemetryRetention();
  startDataRetention();
  startSupportAutoClose();
  startBlogJobs();
  // Sessões do painel e do portal do afiliado vivem no banco — limpa as vencidas no
  // boot e a cada 6h.
  purgeExpiredAdminSessions();
  purgeExpiredPasswordResets();
  purgeExpiredAffiliateSessions();
  setInterval(() => {
    purgeExpiredAdminSessions();
    purgeExpiredPasswordResets();
    purgeExpiredAffiliateSessions();
  }, 6 * 3600e3).unref?.();
  app.listen(PORT, () => console.log(`[kuruk-cloud] ouvindo em http://localhost:${PORT}`));
}
