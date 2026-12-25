import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'labels',
  recurso: 'labels.generator',
  dicas: [
    { id: 'labels.gerar.escolher', rota: '/app/labels', permissao: 'labels.generate', titulo: 'Escolha os produtos', texto: 'Busque pelo nome ou bipe o código, ajuste as cópias e escolha o modelo de folha.' },
    { id: 'labels.gerar.codigo', rota: '/app/labels', permissao: 'labels.generate', titulo: 'Sem código? O Kuruk cria', texto: 'Produto sem código de barras ganha um código interno, que fica salvo no cadastro e é lido no caixa.' },
    { id: 'labels.gerar.modelos', rota: '/app/labels', permissao: 'labels.sheets.manage', titulo: 'Sua folha de etiquetas', texto: 'Há modelos padrão Pimaco. Se a sua folha for diferente, salve um modelo com as medidas dela.' },
    { id: 'labels.historico.reimprimir', rota: '/app/labels/historico', permissao: 'labels.generate', titulo: 'Imprimir de novo', texto: '“Reimprimir” repete exatamente a mesma folha, sem escolher os produtos outra vez.' },
  ],
};

export default pack;
