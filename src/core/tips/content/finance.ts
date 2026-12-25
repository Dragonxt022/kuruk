import type { TipPack } from '../types';

const F = '/app/finance';

const pack: TipPack = {
  modulo: 'finance',
  dicas: [
    { id: 'finance.caixa.abrir', rota: F + '/caixa', permissao: 'finance.cash.open', quando: 'caixa_fechado', titulo: 'Comece o dia abrindo o caixa', texto: 'Informe o troco que está na gaveta. Sem caixa aberto não dá para vender.' },
    { id: 'finance.caixa.sangria', rota: F + '/caixa', permissao: 'finance.cash.move', titulo: 'Sangria e suprimento', texto: 'Tirou dinheiro da gaveta? Lance uma sangria. Colocou mais troco? Lance um suprimento. Assim o fechamento bate.' },
    { id: 'finance.caixa.contar', rota: F + '/caixa', permissao: 'finance.cash.close', titulo: 'Contar notas e moedas', texto: 'No fechamento, escolha “Contar notas e moedas” e informe as quantidades. O sistema soma e mostra se sobrou ou faltou.' },
    { id: 'finance.caixa.historico', rota: F + '/caixa', permissao: 'finance.cash.view', titulo: 'Fechamentos anteriores', texto: 'No “Histórico de caixas”, abra o “Relatório” de qualquer turno. Os filtros escolhem o período.' },

    { id: 'finance.pagar.nova', rota: F + '/pagar', permissao: 'finance.payables.create', titulo: 'Não esqueça de pagar', texto: 'Lance aluguel, luz e boletos em “Nova conta”. Dá para parcelar e escolher a categoria que vai para o DRE.' },
    { id: 'finance.pagar.anexo', rota: F + '/pagar', permissao: 'finance.payables.edit', titulo: 'Guarde o boleto junto', texto: 'Anexe o boleto ou o comprovante à conta. O arquivo fica guardado neste computador.' },
    { id: 'finance.receber.prazo', rota: F + '/receber', permissao: 'finance.receivables.view', titulo: 'O fiado aparece sozinho', texto: 'Venda a prazo cria a conta aqui, uma por parcela. Contas de fora da venda você lança em “Nova conta”.' },
    { id: 'finance.receber.parcial', rota: F + '/receber', permissao: 'finance.receivables.receive', titulo: 'Recebeu só uma parte?', texto: 'Informe o valor pago. O que faltar passa para a próxima parcela em aberto ou vira uma nova.' },

    { id: 'finance.fluxo.periodo', rota: F + '/fluxo', permissao: 'finance.reports.view', titulo: 'Entrou e saiu, dia a dia', texto: 'Escolha o período e veja entradas, saídas e saldo de cada dia.' },
    { id: 'finance.formas.taxa', rota: F + '/formas-pagamento', permissao: 'finance.paymethods.edit', titulo: 'Coloque a taxa da maquininha', texto: 'Cadastre cada maquininha com a taxa real. Ela é descontada nos relatórios e você vê quanto sobra.' },
    { id: 'finance.formas.ordem', rota: F + '/formas-pagamento', permissao: 'finance.paymethods.view', titulo: 'Uma por condição', texto: 'Débito e crédito de operadoras diferentes podem ser formas separadas, cada uma com sua taxa.' },
    { id: 'finance.convenios.fatura', rota: F + '/convenios', permissao: 'finance.agreements.view', titulo: 'Venda para empresa conveniada', texto: 'As compras dos funcionários vinculados se acumulam e viram uma fatura no dia de fechamento. “Gerar fatura agora” antecipa.' },
    { id: 'finance.reconciliacao.negativo', rota: F + '/reconciliacao', permissao: 'finance.reconciliation.view', titulo: 'Saldo negativo de cliente', texto: 'Aparece aqui quem ficou com crédito ou pontos negativos, por exemplo após usar em dois computadores sem internet.' },
  ],
};

export default pack;
