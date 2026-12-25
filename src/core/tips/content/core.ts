import type { TipPack } from '../types';

const pack: TipPack = {
  modulo: 'core',
  dicas: [
    // Tela inicial
    { id: 'core.inicio.atalhos', rota: '/', titulo: 'Tudo começa por aqui', texto: 'Cada cartão abre uma área do sistema. O que aparece depende do seu cargo e do que a loja usa.' },
    { id: 'core.inicio.ordem', rota: '/', permissao: 'settings.edit', titulo: 'Arrume os atalhos do seu jeito', texto: 'Arraste um cartão para mudar a ordem. A arrumação vale para todos os aparelhos da loja.' },
    { id: 'core.inicio.dicas', rota: '/', titulo: 'A lâmpada no topo', texto: 'Em cada tela, a lâmpada lá em cima guarda as dicas daquele lugar. Toque nela quando quiser relembrar ou desligar as dicas.' },

    // Notificações
    { id: 'core.notificacoes.organizar', rota: '/notificacoes', titulo: 'Avisos num lugar só', texto: 'Aqui ficam os avisos do sistema e as mensagens do suporte. Marque como favorita o que quiser achar depois.' },
    { id: 'core.notificacoes.categorias', rota: '/notificacoes', titulo: 'Crie suas categorias', texto: 'Em “Minhas categorias” você separa as mensagens por assunto. A organização é só sua, não muda a dos colegas.' },

    // Usuários e cargos
    { id: 'core.usuarios.proprio', rota: '/admin/usuarios', permissao: 'users.view', titulo: 'Um acesso para cada pessoa', texto: 'Com um usuário para cada funcionário, você sabe quem vendeu, quem cancelou e quem mexeu no caixa.', link: { rotulo: 'Ver cargos', href: '/admin/cargos', permissao: 'roles.view' } },
    { id: 'core.usuarios.abertura', rota: '/admin/usuarios', permissao: 'users.edit', titulo: 'Abrir direto na tela de trabalho', texto: 'Ao editar um usuário, você pode escolher o módulo que abre assim que ele entra. Bom para o caixa, a cozinha e o garçom.' },
    { id: 'core.cargos.modelo', rota: '/admin/cargos', permissao: 'roles.view', titulo: 'Comece por um modelo pronto', texto: 'O cargo define o que a pessoa enxerga e faz. Ao criar um, use “Usar modelo pronto” e depois ajuste o que precisar.' },
    { id: 'core.cargos.busca', rota: '/admin/cargos', permissao: 'roles.edit', titulo: 'Dê só o necessário', texto: 'Permissões como cancelar venda, dar desconto e fechar caixa mexem com dinheiro. Marque apenas para quem precisa.' },

    // Auditoria e backup
    { id: 'core.auditoria.quem', rota: '/admin/auditoria', permissao: 'audit.view', titulo: 'Quem fez o quê', texto: 'Filtre por hoje, 7 dias ou um período e abra um registro para ver o que mudou. Dá para exportar em CSV.' },
    { id: 'core.backup.diario', rota: '/admin/backup', permissao: 'backup.view', titulo: 'Cópia de segurança', texto: 'O Kuruk faz um backup por dia, às 23h. Antes de uma mudança grande, vale fazer um manual também.' },
    { id: 'core.backup.restaurar', rota: '/admin/backup', permissao: 'backup.restore', titulo: 'Restaurar volta no tempo', texto: 'Restaurar um backup devolve o sistema ao estado daquele dia: o que foi feito depois se perde. Use só quando precisar mesmo.' },

    // Configurações, recursos, cobranças e integrações
    { id: 'core.config.empresa', rota: '/admin/configuracoes', permissao: 'settings.view', titulo: 'Seus dados no cupom', texto: 'Na aba “Empresa”, preencha nome, documento e endereço e envie sua logo. Eles saem no cupom e no orçamento.' },
    { id: 'core.config.rede', rota: '/admin/configuracoes', permissao: 'settings.edit', titulo: 'Use pelo celular na loja', texto: 'A aba “Rede local” libera o acesso de outros aparelhos no mesmo Wi-Fi, como o celular do garçom ou a tela da cozinha.' },
    { id: 'core.config.pdv', rota: '/admin/configuracoes', permissao: 'settings.edit', titulo: 'Regras do caixa', texto: 'Na aba “Vendas” você decide, por exemplo, o desconto máximo sem pedir o PIN e se o cupom imprime sozinho.' },
    { id: 'core.recursos.ligar', rota: '/admin/recursos', permissao: 'settings.capabilities.edit', titulo: 'Ligue só o que usa', texto: 'Cada recurso ligado aparece no sistema; desligado, some e deixa as telas mais simples. Os marcados como beta ainda estão em avaliação.' },
    { id: 'core.cobrancas.plano', rota: '/admin/cobrancas', permissao: 'billing.view', titulo: 'Sua assinatura', texto: 'Aqui você vê até quando o plano vale, paga e guarda o histórico das cobranças.' },
    { id: 'core.integracoes.conectar', rota: '/admin/integracoes', titulo: 'Ligar outros serviços', texto: 'As integrações conectam o Kuruk a serviços de fora, como o Mais Delivery e a maquininha do Mercado Pago.' },
  ],
};

export default pack;
