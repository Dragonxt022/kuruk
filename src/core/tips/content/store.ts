import type { TipPack } from '../types';

const PDV = '/app/store/pdv';
const VENDAS = '/app/store/vendas';
const ORC = '/app/store/orcamentos';

const pack: TipPack = {
  modulo: 'store',
  dicas: [
    { id: 'store.pdv.caixa', rota: PDV, quando: 'caixa_fechado', titulo: 'Abra o caixa para vender', texto: 'Sem caixa aberto a venda não fecha. Abra informando o dinheiro de troco que está na gaveta.' },
    { id: 'store.pdv.produtos', rota: PDV, quando: 'sem_produtos', titulo: 'Cadastre o primeiro produto', texto: 'O caixa vende o que está no cadastro. Cadastre nome e preço e o produto já aparece na busca.', link: { rotulo: 'Ir para Produtos', href: '/app/commercial/produtos', permissao: 'commercial.products.create' } },
    { id: 'store.pdv.busca', rota: PDV, titulo: 'Bipe ou digite', texto: 'Passe o leitor ou digite parte do nome e aperte Enter. F1 volta para a busca de onde você estiver.' },
    { id: 'store.pdv.quantidade', rota: PDV, titulo: 'Várias unidades de uma vez', texto: 'Digite 3* antes do código para lançar 3. Com a busca vazia, a tecla * muda a quantidade do último item.' },
    { id: 'store.pdv.pagar', rota: PDV, titulo: 'Feche a venda pelo teclado', texto: 'F2 abre o pagamento. F10 lança o restante e finaliza: dinheiro exato é F10, F10.' },
    { id: 'store.pdv.formas', rota: PDV, titulo: 'Pagamento dividido', texto: 'Na tela de pagamento você pode usar mais de uma forma: digite o valor de cada uma até fechar o total.' },
    { id: 'store.pdv.cliente', rota: PDV, titulo: 'Coloque o cliente na venda', texto: 'F8 identifica o cliente. É preciso para vender a prazo, usar convênio, crédito de troca ou pontos.' },
    { id: 'store.pdv.atalhos', rota: PDV, titulo: 'Mais atalhos', texto: 'Com a busca vazia, Del tira o último item. F9 limpa o carrinho, F3 abre a calculadora e F11 imprime a última venda.' },
    { id: 'store.pdv.desconto', rota: PDV, permissao: 'store.sales.discount', titulo: 'Desconto e acréscimo', texto: 'F4 dá desconto e F7 soma um acréscimo, antes de fechar a venda.' },
    { id: 'store.pdv.orcamento', rota: PDV, permissao: 'store.quotes.create', titulo: 'Cliente vai pensar?', texto: 'F6 salva o carrinho como orçamento. O preço fica guardado e o estoque não muda.' },

    { id: 'store.vendas.filtros', rota: VENDAS, permissao: 'store.sales.view', titulo: 'Ache qualquer venda', texto: 'Busque pelo nome do cliente ou pelo número da venda e filtre por período e forma de pagamento. Em “Detalhes” você vê itens e pagamentos.' },
    { id: 'store.vendas.devolucao', rota: VENDAS, permissao: 'store.sales.return', titulo: 'Troca de um item só', texto: 'Para devolver parte da compra, abra a venda e use “Devolver itens”. O estoque volta e você escolhe: dinheiro, crédito de troca ou nada.' },
    { id: 'store.vendas.cancelar', rota: VENDAS, permissao: 'store.sales.cancel', titulo: 'Cancelar desfaz tudo', texto: 'Cancelar a venda devolve o estoque e estorna o dinheiro. Se houver nota fiscal, cancele a nota primeiro.' },
    { id: 'store.vendas.cupom', rota: VENDAS, permissao: 'store.sales.view', titulo: 'Segunda via', texto: 'O botão “Cupom” reimprime o comprovante de uma venda antiga.' },

    { id: 'store.orcamentos.converter', rota: ORC, permissao: 'store.quotes.view', titulo: 'Orçamento vira venda', texto: 'Quando o cliente aprovar, use “Faturar no PDV”. O preço combinado é mantido, mesmo que o produto tenha subido.' },
    { id: 'store.orcamentos.editar', rota: ORC, permissao: 'store.quotes.edit', titulo: 'Mudou o pedido?', texto: '“Editar no PDV” leva o orçamento de volta ao carrinho para incluir ou tirar itens.' },
  ],
};

export default pack;
