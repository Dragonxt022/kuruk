import { Router } from 'express';
import { getCloudServerUrl } from '../config/cloud';
import { validateBody } from '../../shared/validateBody';
import { activateLicenseSchema, requestTrialSchema } from '../../shared/schemas';
import { activateLicense, requestTrial, isActivated } from './service';

/**
 * Rotas PÚBLICAS (sem `requireAuth`) — a tela de ativação precisa ser alcançável antes
 * de existir qualquer sessão. Montadas em server.ts antes do gate `requireActivation`.
 */
const router = Router();

router.get('/ativacao', (_req, res) => {
  if (isActivated()) {
    res.redirect('/');
    return;
  }
  res.render('activation', { error: null });
});

/** Planos à venda, para a tela de ativação. Sem nuvem, a lista vem vazia e a tela usa o texto fixo. */
router.get('/api/activation/plans', async (_req, res) => {
  const url = getCloudServerUrl();
  try {
    if (!url) throw new Error('nuvem não configurada');
    const r = await fetch(`${url.replace(/\/$/, '')}/api/public/plans`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(String(r.status));
    const body = (await r.json()) as { plans?: unknown };
    res.json({ plans: Array.isArray(body.plans) ? body.plans : [] });
  } catch {
    res.json({ plans: [] });
  }
});

router.post('/api/activation/activate', validateBody(activateLicenseSchema), async (req, res) => {
  const { companyUuid, licenseKey } = req.body;
  // UUID opcional: sem ele, `activateLicense` pergunta à nuvem a qual empresa a chave
  // pertence. O campo continua existindo na tela (recolhido) para licença antiga e para
  // quando a nuvem não conseguir resolver.
  const uuid = companyUuid ? String(companyUuid).trim() : '';
  const result = await activateLicense(uuid || null, String(licenseKey).trim());
  if (!result.ok) {
    const statusCode = result.reason === 'offline' ? 503 : result.reason === 'invalid_credentials' ? 401 : 403;
    res.status(statusCode).json({ error: result.error, reason: result.reason });
    return;
  }
  res.json({ ok: true });
});

router.post('/api/activation/request-trial', validateBody(requestTrialSchema), async (req, res) => {
  const { contactName, phone } = req.body as { contactName: string; phone: string };
  const result = await requestTrial(contactName, phone);
  if (!result.ok) {
    const statusCode = result.reason === 'offline' ? 503 : 409;
    res.status(statusCode).json({ error: result.error, reason: result.reason });
    return;
  }
  res.json({ ok: true });
});

export default router;
