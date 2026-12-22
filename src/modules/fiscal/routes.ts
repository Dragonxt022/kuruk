import { Router } from 'express';
import { requirePermission } from '../../core/permissions/middleware';
import { requireCapability } from '../../core/capabilities/middleware';
import { validateBody } from '../../shared/validateBody';
import {
  saveFiscalConfigSchema,
  saveFiscalEmpresaSchema,
  saveFiscalCredentialsSchema,
  uploadCertificateSchema,
  emitFiscalDocumentSchema,
  cancelFiscalDocumentSchema,
  connectFocusSchema,
  acceptFiscalPriceSchema,
} from '../../shared/schemas';
import { fiscalController } from './controllers/FiscalController';

/**
 * API do módulo fiscal (/api/fiscal).
 *
 * `requireCapability('fiscal.nfce')` em TODAS as rotas: com o beta desligado a API responde
 * 403 `Recurso desativado: fiscal.nfce`, que a UI já traduz no modal "Ativar agora"
 * (`partials/capability-gate.ejs`). Nada aqui roda por acidente.
 */
const router = Router();

router.use(requireCapability('fiscal.nfce'));

// Configuração
router.get('/config', requirePermission('fiscal.config.view'), fiscalController.getState);
router.get('/readiness', requirePermission('fiscal.config.view'), fiscalController.getReadiness);
router.get('/municipios', requirePermission('fiscal.config.view'), fiscalController.listMunicipios);
router.put('/config', requirePermission('fiscal.config.edit'), validateBody(saveFiscalConfigSchema), fiscalController.saveConfig);
router.put('/empresa', requirePermission('fiscal.config.edit'), validateBody(saveFiscalEmpresaSchema), fiscalController.saveEmpresa);
router.put('/credenciais', requirePermission('fiscal.config.edit'), validateBody(saveFiscalCredentialsSchema), fiscalController.saveCredentials);
router.put('/ambiente', requirePermission('fiscal.config.edit'), fiscalController.setEnvironment);
router.post('/certificado', requirePermission('fiscal.config.edit'), validateBody(uploadCertificateSchema), fiscalController.uploadCertificate);
router.post('/certificado/teste', requirePermission('fiscal.config.edit'), fiscalController.generateTestCertificate);
router.delete('/certificado', requirePermission('fiscal.config.edit'), fiscalController.removeCertificate);
router.get('/cep/:cep', requirePermission('fiscal.config.view'), fiscalController.lookupCep);
// Focus NFe: conexão da loja (pela nuvem) e nota de teste de R$ 1,00.
router.get('/focus', requirePermission('fiscal.config.view'), fiscalController.focusStatus);
router.post('/focus/aceite', requirePermission('fiscal.config.edit'), validateBody(acceptFiscalPriceSchema), fiscalController.acceptPrice);
router.post('/focus/conectar', requirePermission('fiscal.config.edit'), validateBody(connectFocusSchema), fiscalController.connectFocus);
router.post('/focus/teste', requirePermission('fiscal.config.edit'), fiscalController.emitTest);
// Atalho de demonstração: preenche emitente, credenciais e certificado de teste de uma vez.
router.post('/configuracao-teste', requirePermission('fiscal.config.edit'), fiscalController.configureTestEnvironment);

// Documentos
router.get('/documentos', requirePermission('fiscal.documents.view'), fiscalController.listDocuments);
router.get('/documentos/resumo', requirePermission('fiscal.documents.view'), fiscalController.documentsSummary);
router.get('/documentos/export.csv', requirePermission('fiscal.documents.view'), fiscalController.exportDocuments);
router.get('/documentos/vendas-disponiveis', requirePermission('fiscal.documents.view'), fiscalController.listAvailableSales);
router.get('/documentos/venda/:saleId', requirePermission('fiscal.documents.view'), fiscalController.getBySale);
router.post('/documentos/emitir', requirePermission('fiscal.emit'), validateBody(emitFiscalDocumentSchema), fiscalController.emitDocument);
router.post('/documentos/:id/cancelar', requirePermission('fiscal.cancel'), validateBody(cancelFiscalDocumentSchema), fiscalController.cancelDocument);
router.get('/documentos/:id/xml', requirePermission('fiscal.documents.view'), fiscalController.downloadDocumentXml);

export default router;
