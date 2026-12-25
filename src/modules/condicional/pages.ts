import { Router } from 'express';
import { assertAuth } from '../../shared/auth';
import { hasCapability } from '../../core/capabilities/service';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import { getCondicional } from './condicional';

const router = Router();

router.use((req, res, next) => {
  assertAuth(req);
  if (!hasCapability('condicional.vendas') || !req.user.permissions.has('store.sales.create')) return res.redirect('/');
  next();
});

router.get('/', (req, res) => {
  assertAuth(req);
  res.render('condicional', { user: req.user });
});

router.get('/:id/imprimir', (req, res) => {
  const condicional = getCondicional(Number(req.params.id));
  if (!condicional) return res.status(404).send('Condicional não encontrada.');
  res.render('condicional-print', {
    condicional,
    company: {
      name: settingsRepository.get('empresa.nome') || 'Kuruk',
      document: settingsRepository.get('empresa.documento'),
      address: settingsRepository.get('empresa.endereco'),
    },
  });
});

export default router;
