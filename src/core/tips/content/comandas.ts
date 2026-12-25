import type { TipPack } from '../types';

const M = '/app/comandas/mesas';
const D = '/app/comandas/mesas/:id';

const pack: TipPack = {
  modulo: 'comandas',
  recurso: 'comandas.mesas',
  dicas: [
    { id: 'comandas.mesas.cadastrar', rota: M, permissao: 'comandas.tables.manage', quando: 'sem_mesas', titulo: 'Crie suas mesas', texto: 'Use “Gerar em sequência” para criar várias de uma vez, numeradas.' },
    { id: 'comandas.mesas.abrir', rota: M, permissao: 'comandas.manage', titulo: 'Toque para abrir', texto: 'Um toque numa mesa livre abre a conta. As cores mostram o que está livre, em atendimento ou esperando para pagar.' },
    { id: 'comandas.mesas.qr', rota: M, permissao: 'comandas.tables.manage', recurso: 'comandas.pedido_qr', titulo: 'Pedido pelo celular do cliente', texto: 'Cada mesa pode ter um QR Code. O cliente monta o pedido e o garçom confirma antes de ir para a cozinha.' },
    { id: 'comandas.mesas.semmesa', rota: M, permissao: 'comandas.manage', titulo: 'Comanda sem mesa', texto: 'Contas criadas por uma divisão aparecem abaixo das mesas. Use o botão “Mesa” para colocá-las numa mesa livre.' },

    { id: 'comandas.detalhe.lancar', rota: D, permissao: 'comandas.manage', titulo: 'Lance e envie', texto: 'Toque nos produtos para lançar e depois use “Enviar p/ cozinha”. Lançar sozinho não avisa a cozinha.' },
    { id: 'comandas.detalhe.obs', rota: D, permissao: 'comandas.manage', titulo: 'Sem cebola?', texto: 'Use “Obs.” no item para anotar o pedido do cliente. A anotação vai junto para a cozinha.' },
    { id: 'comandas.detalhe.dividir', rota: D, permissao: 'comandas.manage', titulo: 'Cada um paga o seu', texto: '“Dividir” leva os itens escolhidos para uma nova comanda. “Unir” faz o contrário.' },
    { id: 'comandas.detalhe.transferir', rota: D, permissao: 'comandas.manage', titulo: 'Cliente mudou de mesa', texto: 'Transfira a comanda para outra mesa livre sem relançar nada.' },
    { id: 'comandas.detalhe.fechar', rota: D, permissao: 'comandas.manage', titulo: 'Fechar a conta', texto: '“Fechar conta” leva a comanda para o pagamento. Depois de paga, a mesa fica livre.' },
  ],
};

export default pack;
