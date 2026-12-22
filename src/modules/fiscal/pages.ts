import { Router, type Request, type Response } from 'express';
import { assertAuth } from '../../shared/auth';
import { hasCapability } from '../../core/capabilities/service';
import { buildDanfe } from './services/danfe';

/**
 * Páginas do módulo fiscal (montadas em /app/fiscal, já autenticadas).
 *
 * Com o beta desligado a página redireciona para a home em vez de renderizar: o item nem
 * aparece no menu (`capability` no manifesto), então chegar aqui significa URL digitada
 * à mão ou um link antigo.
 */
const router = Router();

function page(view: string, permission: string) {
  return (req: Request, res: Response) => {
    assertAuth(req);
    if (!hasCapability('fiscal.nfce')) return res.redirect('/');
    if (!req.user.permissions.has(permission)) return res.redirect('/');
    res.render(view, { user: req.user });
  };
}

router.get('/notas', page('fiscal-documents', 'fiscal.documents.view'));
/** Mesma nota em dois papéis: folha A4 (`danfe`) e bobina de 80 mm (`cupom`). */
for (const [formato, view] of [['danfe', 'fiscal-danfe'], ['cupom', 'fiscal-cupom']] as const) {
router.get(`/notas/:id/${formato}`, async (req: Request, res: Response) => {
  assertAuth(req);
  if (!hasCapability('fiscal.nfce')) return res.redirect('/');
  // Quem emite no caixa precisa imprimir, mesmo sem acesso à lista de notas.
  if (!req.user.permissions.has('fiscal.documents.view') && !req.user.permissions.has('fiscal.emit')) return res.redirect('/');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.redirect('/app/fiscal/notas');
  const data = await buildDanfe(id);
  if (!data) return res.redirect('/app/fiscal/notas');
  res.render(view, {
    user: req.user,
    ...data,
    autoPrint: String(req.query.print ?? '') === '1',
  });
});
}
router.get('/configuracao', page('fiscal-config', 'fiscal.config.view'));
router.get('/produtos', page('fiscal-products', 'fiscal.config.edit'));

export default router;
