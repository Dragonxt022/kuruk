import type { TipPack } from '../types';

const P = '/app/commercial/produtos';
const C = '/app/commercial/clientes';
const COMPRAS = '/app/commercial/compras';

const pack: TipPack = {
  modulo: 'commercial',
  dicas: [
    { id: 'commercial.produtos.primeiro', rota: P, permissao: 'commercial.products.create', quando: 'sem_produtos', titulo: 'Seu primeiro produto', texto: 'Clique em “Novo produto”. Nome e preço já bastam para vender; o resto você completa depois.' },
    { id: 'commercial.produtos.codigo', rota: P, permissao: 'commercial.products.create', titulo: 'Produto sem código de barras', texto: 'No cadastro, use “Gerar código interno”. Depois é só imprimir a etiqueta e bipar no caixa.', link: { rotulo: 'Ir para Etiquetas', href: '/app/labels', permissao: 'labels.generate', recurso: 'labels.generator' } },
    { id: 'commercial.produtos.margem', rota: P, permissao: 'commercial.products.price', titulo: 'Quanto cobrar?', texto: 'Informe o custo e use “Calcular margem” para chegar ao preço de venda.' },
    { id: 'commercial.produtos.estoque', rota: P, permissao: 'commercial.stock.move', estoque: true, titulo: 'Corrigindo o estoque', texto: 'Para acertar a contagem, use o botão “Estoque” do produto. Cada entrada, saída e ajuste fica registrado.' },
    { id: 'commercial.produtos.duplicar', rota: P, permissao: 'commercial.products.create', titulo: 'Cadastro parecido?', texto: '“Duplicar” copia um produto para você mudar só o que é diferente.' },
    { id: 'commercial.produtos.planilha', rota: P, permissao: 'commercial.products.create', titulo: 'Muitos produtos de uma vez', texto: '“Importar / Exportar” traz sua lista de uma planilha e também salva o catálogo atual.' },
    { id: 'commercial.produtos.variantes', rota: P, permissao: 'commercial.products.variants.manage', recurso: 'commercial.variantes', titulo: 'Tamanhos e cores', texto: 'Escolha o tipo “Variantes” para um produto com tamanho ou cor. Cada variação tem seu próprio código e estoque.' },
    { id: 'commercial.produtos.complementos', rota: P, permissao: 'commercial.products.complements.manage', recurso: 'commercial.complementos', titulo: 'Adicionais e opções', texto: 'Em “Complementos” você monta grupos como “Adicionais” ou “Ponto da carne”. O caixa pergunta na hora da venda.' },
    { id: 'commercial.produtos.kits', rota: P, permissao: 'commercial.products.kits.manage', recurso: 'commercial.kits', titulo: 'Venda em combo', texto: 'O tipo “Kit” ou “Combo” vende vários itens como um só e baixa o estoque de cada um.' },
    { id: 'commercial.produtos.producao', rota: P, permissao: 'commercial.products.recipe.manage', recurso: 'commercial.producao', titulo: 'Feito na casa', texto: 'No tipo “Produzido” você cadastra a receita. A cada venda, os ingredientes saem do estoque sozinhos.' },

    { id: 'commercial.categorias.filtro', rota: '/app/commercial/categorias', permissao: 'commercial.products.view', titulo: 'Categorias agilizam a venda', texto: 'Elas viram filtros no caixa, nas compras e nas comandas. Uma imagem ajuda a reconhecer de relance.' },
    { id: 'commercial.categorias.excluir', rota: '/app/commercial/categorias', permissao: 'commercial.products.view', titulo: 'Excluir não apaga produto', texto: 'Ao excluir uma categoria, você escolhe para onde vão os produtos dela.' },
    { id: 'commercial.organizar.aceitar', rota: '/app/commercial/organizar', permissao: 'commercial.products.view', titulo: 'O sistema sugere, você decide', texto: 'As sugestões vêm do seu cadastro e das suas vendas. Nada muda sem você aceitar.' },
    { id: 'commercial.organizar.minimo', rota: '/app/commercial/organizar', permissao: 'commercial.products.view', estoque: true, titulo: 'Aviso de que está acabando', texto: 'Defina o estoque mínimo dos produtos importantes. Sem ele, o sistema não sabe quando avisar.' },

    { id: 'commercial.clientes.primeiro', rota: C, permissao: 'commercial.customers.create', quando: 'sem_clientes', titulo: 'Cadastre quem compra sempre', texto: 'Só o nome já vale. Com o cliente cadastrado dá para vender a prazo e ver o histórico dele.' },
    { id: 'commercial.clientes.filtros', rota: C, permissao: 'commercial.customers.view', titulo: 'Quem chamar hoje?', texto: 'Em “Filtros” você acha quem está devendo, quem faz aniversário no mês e quem sumiu há um tempo.' },
    { id: 'commercial.clientes.ficha', rota: C, permissao: 'commercial.customers.view', titulo: 'A ficha do cliente', texto: '“Ver ficha” reúne compras, contas em aberto, crédito de troca e pontos.' },
    { id: 'commercial.ficha.receber', rota: C + '/:id', permissao: 'commercial.customers.view', titulo: 'Receber de quem deve', texto: 'Use “Receber” na conta em aberto. Se o cliente pagar só uma parte, o que faltar vai para a próxima parcela.' },
    { id: 'commercial.ficha.credito', rota: C + '/:id', permissao: 'commercial.customers.creditgrant', titulo: 'Crédito de troca', texto: '“Conceder crédito de troca” dá um saldo que o cliente usa como pagamento numa próxima compra.' },
    { id: 'commercial.compras_cliente.historico', rota: C + '/:id/compras', permissao: 'commercial.customers.view', titulo: 'O que este cliente leva', texto: 'O histórico mostra as compras dele — útil para lembrar tamanho, marca ou o pedido de sempre.' },
    { id: 'commercial.financeiro_cliente.receber', rota: C + '/:id/financeiro', permissao: 'commercial.customers.view', titulo: 'Contas deste cliente', texto: 'Aqui estão as parcelas pagas e em aberto. Em atraso, a multa e os juros configurados já aparecem.' },

    { id: 'commercial.fornecedores.primeiro', rota: '/app/commercial/fornecedores', permissao: 'commercial.suppliers.create', quando: 'sem_fornecedores', titulo: 'De quem você compra', texto: 'Cadastre seus fornecedores para ligar cada compra e conta a pagar a quem vendeu.' },
    { id: 'commercial.fornecedores.uso', rota: '/app/commercial/fornecedores', permissao: 'commercial.suppliers.view', titulo: 'Aparece nas compras', texto: 'O fornecedor cadastrado aqui pode ser escolhido em Compras e em Contas a pagar.', link: { rotulo: 'Ir para Compras', href: COMPRAS, permissao: 'commercial.purchases.view' } },

    { id: 'commercial.lotes.vencendo', rota: '/app/commercial/lotes', permissao: 'commercial.stock.view', estoque: true, titulo: 'Fique de olho na validade', texto: 'Aqui ficam os lotes perto de vencer. O sistema vende primeiro o que vence antes.' },
    { id: 'commercial.lotes.baixa', rota: '/app/commercial/lotes', permissao: 'commercial.stock.move', estoque: true, titulo: 'Venceu? Dê baixa', texto: '“Dar baixa” tira o lote do estoque e deixa registrado, sem precisar fazer ajuste na mão.' },

    { id: 'commercial.precos.faixas', rota: '/app/commercial/listas-de-preco', permissao: 'commercial.pricelists.manage', titulo: 'Preço de atacado', texto: 'Crie uma lista e informe a quantidade mínima de cada preço. O caixa aplica sozinho.' },
    { id: 'commercial.precos.cliente', rota: '/app/commercial/listas-de-preco', permissao: 'commercial.pricelists.view', titulo: 'Qual preço vale?', texto: 'Primeiro a lista do cliente, depois a lista padrão e por último o preço do cadastro.' },

    { id: 'commercial.compras.carrinho', rota: COMPRAS, permissao: 'commercial.purchases.create', titulo: 'Mercadoria chegou', texto: 'Monte o carrinho com o que veio e finalize. A compra fica como rascunho até você receber.' },
    { id: 'commercial.compras.receber', rota: COMPRAS, permissao: 'commercial.purchases.create', titulo: 'Receber é o que soma', texto: 'No “Histórico”, confira o rascunho e use “Receber”. Só então o estoque e o custo são atualizados.' },
    { id: 'commercial.compras.caixa', rota: COMPRAS, permissao: 'commercial.purchases.create', titulo: 'Comprou em caixa fechada?', texto: 'Informe quantas unidades vêm em cada caixa. O sistema converte para a unidade que você vende.' },
    { id: 'commercial.compras.nfe', rota: COMPRAS, permissao: 'nfe.import.view', recurso: 'nfe.import', titulo: 'Tem o XML da nota?', texto: 'Importe a NF-e e evite digitar item por item.', link: { rotulo: 'Importar NF-e', href: '/app/nfe/importar' } },
  ],
};

export default pack;
