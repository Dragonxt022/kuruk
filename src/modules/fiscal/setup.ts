import { registerService } from '../../core/services/registry';
import { hasCapability } from '../../core/capabilities/service';
import { FOCUS_PROVIDER, getConfig, SIMULATED_PROVIDER } from './services/config';
import { startFocusQueue } from './services/focusEmission';
import { fiscalDocumentRepository } from './repositories/FiscalDocumentRepository';

/**
 * Serviço consumido por outros módulos — hoje só o `store`, para saber se uma venda tem
 * documento fiscal de pé antes de deixar cancelá-la.
 *
 * O `store` nunca importa o módulo fiscal: ele chama `hasService('fiscal.documents')` e
 * segue normal se o serviço não existir (mesmo padrão do hook da cozinha em `sales.ts`).
 * Assim uma instalação sem o módulo fiscal continua funcionando sem nenhuma condicional
 * espalhada pelo PDV.
 */
export interface FiscalDocumentsService {
  /** Existe nota pendente, autorizada ou em contingência para esta venda? */
  hasLiveDocument(saleId: number): boolean;
  /** O que o PDV precisa saber para oferecer a nota; `null` = nota fiscal não configurada. */
  pdvOptions(): PdvFiscalOptions | null;
}

export interface PdvFiscalOptions {
  emitirAuto: boolean;
  pedirCpf: boolean;
  teste: boolean;
}

export default function setup(): void {
  const documents: FiscalDocumentsService = {
    hasLiveDocument: (saleId) => fiscalDocumentRepository.hasLiveDocument(saleId),
    pdvOptions: () => {
      const cfg = getConfig();
      const ativo = cfg.provider === FOCUS_PROVIDER || cfg.provider === SIMULATED_PROVIDER;
      if (!ativo || !hasCapability('fiscal.nfce')) return null;
      return {
        emitirAuto: cfg.emitirAuto,
        // O simulador não recebe CPF digitado; pedir seria perguntar à toa.
        pedirCpf: cfg.pedirCpf && cfg.provider === FOCUS_PROVIDER,
        teste: cfg.ambiente === 2,
      };
    },
  };
  registerService('fiscal.documents', documents);
  startFocusQueue();
}
