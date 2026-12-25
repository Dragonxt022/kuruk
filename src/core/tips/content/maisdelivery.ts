import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'maisdelivery',
  dicas: [
    { id: 'maisdelivery.pedidos.acompanhar', rota: '/app/maisdelivery/pedidos', permissao: 'maisdelivery.orders.view', titulo: 'Pedidos do Mais Delivery', texto: 'Filtre por período e situação e abra “Detalhes” para ver o que o cliente pediu.' },
    { id: 'maisdelivery.pedidos.cozinha', rota: '/app/maisdelivery/pedidos', permissao: 'maisdelivery.orders.view', recurso: 'foodservice.cozinha', titulo: 'A cozinha atualiza o pedido', texto: 'Quando a cozinha marca “pronto”, a situação no Mais Delivery também muda.' },
    { id: 'maisdelivery.config.codigo', rota: '/app/maisdelivery/configuracoes', permissao: 'maisdelivery.settings.manage', titulo: 'Conectar sua loja', texto: 'Cole o código de integração que o suporte do Mais Delivery forneceu e escolha o tipo da loja.' },
  ],
};

export default pack;
