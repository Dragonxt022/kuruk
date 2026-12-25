import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'kuruk-pay',
  dicas: [
    { id: 'kurukpay.conectar.conta', rota: '/app/kuruk-pay', permissao: 'kurukpay.settings.manage', titulo: 'Maquininha ligada ao caixa', texto: 'Conecte a conta Mercado Pago da loja e escolha a maquininha Point. O dinheiro cai direto na sua conta.' },
    { id: 'kurukpay.conectar.teste', rota: '/app/kuruk-pay', permissao: 'kurukpay.settings.view', titulo: 'Confira o ambiente', texto: 'No topo você escolhe entre teste e valendo. Cobrança de teste não movimenta dinheiro.' },
    { id: 'kurukpay.pedidos.historico', rota: '/app/kuruk-pay/pedidos', permissao: 'kurukpay.orders.view', titulo: 'Cobranças recentes', texto: 'Aqui você acompanha cada cobrança da maquininha e a situação dela.' },
  ],
};

export default pack;
