import type { TipPack } from '../types';

const K = '/app/foodservice/cozinha';
const R = '/app/foodservice/roteamento';

const pack: TipPack = {
  modulo: 'foodservice',
  recurso: 'foodservice.cozinha',
  dicas: [
    { id: 'foodservice.cozinha.vazia', rota: K, permissao: 'foodservice.routing.manage', quando: 'sem_cozinha', titulo: 'Escolha o que vai para a cozinha', texto: 'Só os produtos marcados viram pedido aqui. Sem marcar nenhum, o painel fica vazio.', link: { rotulo: 'Escolher produtos', href: R } },
    { id: 'foodservice.cozinha.avancar', rota: K, permissao: 'foodservice.kitchen.manage', titulo: 'Um toque por etapa', texto: 'Avance o pedido de pendente para preparo, pronto e entregue. Tocou errado? O botão de voltar desfaz uma etapa.' },
    { id: 'foodservice.cozinha.alarme', rota: K, permissao: 'foodservice.kitchen.view', titulo: 'Para não perder pedido', texto: 'Com o alarme ligado, o som repete até alguém tocar em “Visualizei”.' },
    { id: 'foodservice.cozinha.sons', rota: K, permissao: 'foodservice.kitchen.view', titulo: 'Escolha os sons', texto: 'Em “Sons” você define o toque de pedido novo e de cancelado. A escolha vale só para esta tela.' },
    { id: 'foodservice.roteamento.adicionar', rota: R, permissao: 'foodservice.routing.manage', titulo: 'Lanche sim, refrigerante não', texto: 'Adicione só o que precisa ser preparado. O resto é vendido normalmente, sem encher a tela da cozinha.' },
    { id: 'foodservice.roteamento.tempo', rota: R, permissao: 'foodservice.routing.manage', titulo: 'Tempo de preparo', texto: 'Informe a estação e os minutos de cada produto para organizar a produção.' },
  ],
};

export default pack;
