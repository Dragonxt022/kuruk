import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'overview',
  dicas: [
    { id: 'overview.painel.resumo', rota: '/app/overview', permissao: 'overview.view', titulo: 'A loja num olhar', texto: 'Caixa, vendas do dia e do mês, contas e estoque baixo. Nada se altera aqui: é só consulta.' },
    { id: 'overview.painel.atalhos', rota: '/app/overview', permissao: 'overview.view', titulo: 'Atalhos rápidos', texto: 'Os botões do topo abrem uma nova venda, o caixa, um produto ou uma conta sem passar pelo menu.' },
    { id: 'overview.painel.periodo', rota: '/app/overview', permissao: 'overview.view', titulo: 'Compare períodos', texto: 'Troque entre semana, mês e ano no gráfico e veja os produtos mais vendidos do período.' },
  ],
};

export default pack;
