import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'condicional',
  recurso: 'condicional.vendas',
  dicas: [
    { id: 'condicional.lista.saida', rota: '/app/condicional', permissao: 'store.sales.create', titulo: 'Provar em casa', texto: 'No PDV, passe as peças e use “Levar para provar (condicional)”. O estoque baixa e nada é cobrado.' },
    { id: 'condicional.lista.acerto', rota: '/app/condicional', permissao: 'store.sales.create', titulo: 'O cliente voltou', texto: 'Use “Cliente voltou”, bipe o que ele devolveu e cobre no PDV só o que ficou.' },
    { id: 'condicional.lista.atraso', rota: '/app/condicional', permissao: 'store.sales.create', titulo: 'Passou do prazo', texto: 'As atrasadas ficam destacadas. O botão “WhatsApp” abre o lembrete pronto para você enviar.' },
  ],
};

export default pack;
