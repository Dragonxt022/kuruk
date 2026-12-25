import type { TipPack } from '../types';

const N = '/app/nfe/importar';

const pack: TipPack = {
  modulo: 'nfe',
  recurso: 'nfe.import',
  dicas: [
    { id: 'nfe.importar.conferir', rota: N, permissao: 'nfe.import.view', titulo: 'Confira antes de confirmar', texto: 'Envie o XML da nota do fornecedor. Nada muda no estoque antes de você revisar e confirmar.' },
    { id: 'nfe.importar.vincular', rota: N, permissao: 'nfe.import.run', titulo: 'Vincular, criar ou ignorar', texto: 'Ligue cada item a um produto que já existe para não cadastrar em dobro. O vínculo é lembrado na próxima nota.' },
    { id: 'nfe.importar.caixa', rota: N, permissao: 'nfe.import.run', titulo: 'Nota em caixa, venda em unidade', texto: 'Quando o sistema pedir, informe quantas unidades vêm na caixa.' },
    { id: 'nfe.importar.historico', rota: N, permissao: 'nfe.import.view', titulo: 'Errou? Dá para refazer', texto: 'Nas importações recentes você pode editar a conferência ou desfazer a nota.' },
  ],
};

export default pack;
