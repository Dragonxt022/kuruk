import { Router } from 'express';
import { z } from 'zod';
import { assertAuth } from '../../shared/auth';
import { validateBody } from '../../shared/validateBody';
import { dismissTip, markSeen, resetTips, setTipsEnabled, tipExists, tipsForPage } from './service';

const router = Router();

/** Dicas da tela atual. O estado é sempre o do usuário da sessão. */
router.get('/', (req, res) => {
  assertAuth(req);
  const path = typeof req.query.path === 'string' ? req.query.path.slice(0, 300) : '/';
  res.json(tipsForPage(path, req.user));
});

const enabledSchema = z.object({ enabled: z.boolean() });
router.post('/enabled', validateBody(enabledSchema), (req, res) => {
  assertAuth(req);
  setTipsEnabled(req.user.id, req.body.enabled);
  res.json({ ok: true });
});

router.post('/reset', (req, res) => {
  assertAuth(req);
  resetTips(req.user.id);
  res.json({ ok: true });
});

router.post('/:id/:acao', (req, res) => {
  assertAuth(req);
  const id = String(req.params.id);
  const acao = String(req.params.acao);
  if (!tipExists(id) || (acao !== 'seen' && acao !== 'dismiss')) {
    res.status(404).json({ error: 'Dica não encontrada.' });
    return;
  }
  if (acao === 'seen') markSeen(req.user.id, id);
  else dismissTip(req.user.id, id);
  res.json({ ok: true });
});

export default router;
