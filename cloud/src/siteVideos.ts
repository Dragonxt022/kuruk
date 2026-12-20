/**
 * Vídeos do canal do Kuruk no YouTube exibidos no site.
 *
 * A capa fica em `public/img/videos/<slug>.jpg`; o player do YouTube só carrega
 * quando a pessoa clica (ver `partials/site/videos.ejs` e `js/site-videos.js`).
 * Para publicar um vídeo novo: inclua aqui, adicione a capa e cite o slug nas páginas.
 */
export const YOUTUBE_CHANNEL_URL = 'https://www.youtube.com/@kurukoficial';

export type SiteVideo = {
  slug: string;
  youtubeId: string;
  title: string;
  text: string;
  duration: string;
};

export const SITE_VIDEOS: SiteVideo[] = [
  {
    slug: 'conheca-o-kuruk',
    youtubeId: 'qeOxdl-HlPU',
    title: 'Conheça o Kuruk',
    text: 'Venda, mesas, cozinha, caixa e equipe no mesmo sistema.',
    duration: '0:48',
  },
  {
    slug: 'fazer-uma-venda',
    youtubeId: 'fLG7tsn3fa4',
    title: 'Uma venda do começo ao fim',
    text: 'Busca pelo nome, atalhos de teclado e troco já calculado.',
    duration: '0:34',
  },
  {
    slug: 'varias-vendas',
    youtubeId: 'G0uymha6Vlw',
    title: 'Até 4 vendas ao mesmo tempo',
    text: 'Abra outra venda sem perder a primeira e troque com um clique.',
    duration: '0:40',
  },
  {
    slug: 'desconto-e-acrescimo',
    youtubeId: 'yi58jsjDvnE',
    title: 'Desconto e acréscimo',
    text: 'Em reais ou em porcentagem, com o motivo registrado.',
    duration: '0:34',
  },
  {
    slug: 'imprimir-cupom',
    youtubeId: 'XfY_29tmFzY',
    title: 'Imprimir o cupom ou não',
    text: 'Você escolhe: perguntar, não perguntar ou imprimir sempre.',
    duration: '0:32',
  },
  {
    slug: 'abrir-e-fechar-caixa',
    youtubeId: 'MI9Y2qfKhaM',
    title: 'Abrir e fechar o caixa',
    text: 'Troco da gaveta, sangria com motivo e diferença no fechamento.',
    duration: '0:36',
  },
  {
    slug: 'mais-vendidos',
    youtubeId: 'Goy68okiFgg',
    title: 'O que sua loja mais vende',
    text: 'Entradas por forma de pagamento e produtos mais vendidos.',
    duration: '0:34',
  },
  {
    slug: 'controle-de-usuarios',
    youtubeId: '73Syy6Y-ExA',
    title: 'Controle de usuários',
    text: 'Cada pessoa da equipe vê só o que precisa.',
    duration: '0:36',
  },
  {
    slug: 'acesso-pelo-celular',
    youtubeId: 'QaC1LxtTEkY',
    title: 'Sua loja de qualquer cidade',
    text: 'Vendas, estoque e contas no celular. Kuruk Web, do plano Diamante.',
    duration: '0:39',
  },
  {
    slug: 'mesa-e-cozinha',
    youtubeId: 'HnDUC51QmAs',
    title: 'Mesa e cozinha sempre juntas',
    text: 'O garçom pede pelo celular e a cozinha recebe com som.',
    duration: '0:58',
  },
];
