import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'dre',
  dicas: [
    { id: 'dre.relatorio.ler', rota: '/app/dre/relatorio', permissao: 'dre.view', titulo: 'Sobrou dinheiro?', texto: 'O DRE parte do que você vendeu e desconta custos, taxas e despesas. A última linha é o resultado do período.' },
    { id: 'dre.relatorio.base', rota: '/app/dre/relatorio', permissao: 'dre.view', titulo: 'Competência ou caixa', texto: 'Competência conta pela data da venda. Caixa conta só o dinheiro que de fato entrou e saiu.' },
    { id: 'dre.relatorio.despesas', rota: '/app/dre/relatorio', permissao: 'dre.view', titulo: 'Despesas entram por Contas a pagar', texto: 'Para uma despesa aparecer aqui, lance a conta e escolha a categoria do DRE.', link: { rotulo: 'Contas a pagar', href: '/app/finance/pagar', permissao: 'finance.payables.view' } },
    { id: 'dre.categorias.organizar', rota: '/app/dre/categorias', permissao: 'dre.categories.edit', titulo: 'Categorias do seu negócio', texto: 'Separe as despesas do jeito que você quer analisar, como aluguel, salários e energia.' },
  ],
};

export default pack;
