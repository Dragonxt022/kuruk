import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'fiscal',
  recurso: 'fiscal.nfce',
  dicas: [
    { id: 'fiscal.config.pendencias', rota: '/app/fiscal/configuracao', permissao: 'fiscal.config.view', titulo: 'O que falta para emitir', texto: 'A lista mostra cada pendência. Resolva os itens em vermelho; com o contador, confirme o regime e os impostos.' },
    { id: 'fiscal.config.teste', rota: '/app/fiscal/configuracao', permissao: 'fiscal.config.edit', titulo: 'Teste antes de valer', texto: 'Faça uma “Emissão de teste” antes de ativar a produção. O emissor simulado não envia nada à SEFAZ.' },
    { id: 'fiscal.notas.cancelar', rota: '/app/fiscal/notas', permissao: 'fiscal.cancel', titulo: 'Cancelar venda com nota', texto: 'Cancele a nota aqui primeiro. Só depois a venda pode ser cancelada.' },
    { id: 'fiscal.notas.arquivos', rota: '/app/fiscal/notas', permissao: 'fiscal.documents.view', titulo: 'Arquivos para o contador', texto: 'Cada nota tem PDF e XML para baixar, e a lista pode ser exportada em CSV.' },
    { id: 'fiscal.produtos.ncm', rota: '/app/fiscal/produtos', permissao: 'fiscal.config.edit', titulo: 'Todo produto precisa de NCM', texto: 'Preencha vários de uma vez aqui. O filtro “Pendentes” mostra o que ainda falta.' },
  ],
};

export default pack;
