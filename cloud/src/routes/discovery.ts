import { Router } from 'express';
import { kindLabel, listPublishedSafe } from '../blog';
import { getCommercialPlans, type CommercialPlan } from '../plans';
import { siteUrl } from '../siteUrl';
import { SITE_VIDEOS, YOUTUBE_CHANNEL_URL } from '../siteVideos';

/**
 * Arquivos que buscadores e agentes de IA leem para entender o site:
 * `/robots.txt`, `/sitemap.xml` e `/llms.txt` (resumo do Kuruk em Markdown, https://llmstxt.org).
 *
 * Preços e vídeos saem das mesmas fontes das páginas. Ao criar uma página pública nova,
 * inclua em PAGES: ela entra no mapa do site e no resumo.
 */
type Page = { path: string; title: string; text: string };

const PRODUCTS: Page[] = [
  { path: '/lojas', title: 'Kuruk Lojas', text: 'roupas, variedades e presentes: grade de tamanhos e cores, estoque por variante, trocas e crédito de loja.' },
  { path: '/farmacias', title: 'Kuruk Farmácias', text: 'farmácias e drogarias: código de barras, lote e validade com alerta de vencimento, convênios e venda a prazo.' },
  { path: '/restaurantes', title: 'Kuruk Restaurantes', text: 'restaurantes, sorveterias e conveniência: mesas, comandas, garçom pelo celular, painel de cozinha e cardápio online com QR code.' },
  { path: '/servicos', title: 'Kuruk Serviços', text: 'assistência técnica, oficinas e prestadores: orçamento que vira venda, ordem de serviço com peças e mão de obra.' },
  { path: '/odonto', title: 'Kuruk Odonto', text: 'clínicas e consultórios odontológicos: agenda, prontuário, odontograma, plano de tratamento e documentos.' },
];

const FEATURES: Page[] = [
  { path: '/recursos', title: 'Todos os módulos', text: 'visão geral; cada negócio ativa só o que precisa.' },
  { path: '/recursos/pdv', title: 'PDV e vendas', text: 'atalhos de teclado, várias vendas ao mesmo tempo, pagamento dividido, troco, desconto com permissão e venda a prazo.' },
  { path: '/recursos/estoque', title: 'Estoque e compras', text: 'entrada de compra, custo médio ponderado, estoque mínimo, ficha técnica e importação por planilha.' },
  { path: '/recursos/importacao-nfe', title: 'Importação de NF-e', text: 'o XML da nota do fornecedor (modelo 55) vira estoque, com conferência linha por linha.' },
  { path: '/recursos/financeiro', title: 'Financeiro e DRE', text: 'abertura e fechamento de caixa, contas a pagar e receber, fluxo de caixa e DRE com custo real.' },
  { path: '/recursos/fiscal', title: 'NFC-e (beta)', text: 'emissão de nota do consumidor pelo PDV com certificado A1. Recurso em avaliação.' },
  { path: '/recursos/restaurante', title: 'Mesas e cozinha', text: 'mapa de mesas, comandas com transferência e divisão, e painel de cozinha por estação.' },
  { path: '/recursos/cardapio-online', title: 'Cardápio online', text: 'página pública com foto, preço e QR code, sem aplicativo.' },
  { path: '/recursos/etiquetas', title: 'Etiquetas', text: 'folhas A4 com código de barras e preço, em modelos Pimaco ou próprios.' },
];

const HELP: Page[] = [
  { path: '/novidades', title: 'Novidades', text: 'artigos, atualizações, vídeos e cursos, com assinatura por e-mail.' },
  { path: '/planos', title: 'Planos e preços', text: 'comparativo completo e dúvidas sobre cobrança.' },
  { path: '/videos', title: 'Vídeos', text: 'demonstrações curtas do sistema em uso.' },
  { path: '/wiki', title: 'Wiki', text: 'como usar cada parte do sistema.' },
  { path: '/baixar', title: 'Baixar', text: 'cadastro com nome, celular e e-mail, e download para Windows.' },
  { path: '/contato', title: 'Contato', text: 'a equipe responde pelo WhatsApp informado no formulário.' },
  { path: '/privacidade', title: 'Privacidade', text: 'dados coletados, cookies e direitos pela LGPD.' },
];

const PAGES = [...PRODUCTS, ...FEATURES, ...HELP];

const SUMMARY =
  'Sistema de gestão para comércio brasileiro: PDV, estoque, financeiro, mesas e cozinha no mesmo programa. Funciona sem internet, com os dados no computador do cliente. Nos planos com nuvem, sincroniza quando a conexão volta.';

function reais(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
}

function planLine(p: CommercialPlan): string {
  const promo = p.promoted
    ? ` (promoção${p.promoUntil ? ` até ${p.promoUntil.split('-').reverse().join('/')}` : ''}; preço normal ${reais(p.originalPriceCents)})`
    : '';
  const extras = [
    p.features.cloud_sync && 'backup e sincronização em nuvem',
    p.features.qr_order && 'cardápio online e pedido por QR code',
    p.features.web_app && 'acesso pelo celular (Kuruk Web)',
  ].filter(Boolean);
  const devices = p.maxDevices === 1 ? '1 computador' : `${p.maxDevices} computadores`;
  return `- ${p.label}: ${reais(p.priceCents)} por mês${promo}, ${devices}${extras.length ? `, com ${extras.join(', ')}` : ''}.`;
}

/** Dados estruturados (schema.org) da página inicial, já seguros para um <script>. */
export function softwareJsonLd(version: string): string {
  const base = siteUrl();
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Kuruk',
    url: `${base}/`,
    description: SUMMARY,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Windows 10 ou superior',
    softwareVersion: version,
    inLanguage: 'pt-BR',
    downloadUrl: `${base}/baixar`,
    publisher: { '@type': 'Organization', name: 'Kuruk', url: `${base}/`, logo: `${base}/logo_kuruk-icon.png`, sameAs: [YOUTUBE_CHANNEL_URL] },
    offers: getCommercialPlans().map((p) => ({
      '@type': 'Offer',
      name: p.label,
      price: (p.priceCents / 100).toFixed(2),
      priceCurrency: 'BRL',
      url: `${base}/planos`,
    })),
  }).replace(/</g, '\\u003c');
}

const router = Router();

router.get('/robots.txt', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(
    [
      '# Buscadores e agentes de IA podem ler as páginas públicas.',
      `# Resumo do Kuruk em texto: ${siteUrl()}/llms.txt`,
      'User-agent: *',
      ...['/admin', '/afiliado', '/api/', '/m/', '/pagar/', '/pay/', '/pedido/', '/baixar/', '/novidades/assinatura/'].map((p) => `Disallow: ${p}`),
      '',
      `Sitemap: ${siteUrl()}/sitemap.xml`,
      '',
    ].join('\n'),
  );
});

router.get('/sitemap.xml', async (_req, res) => {
  const posts = (await listPublishedSafe(1000)).map((p) => `/novidades/${p.slug}`);
  const urls = ['/', ...PAGES.map((p) => p.path), ...posts].map((p) => `  <url><loc>${siteUrl()}${p}</loc></url>`);
  res.set('Cache-Control', 'public, max-age=3600').type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
  );
});

router.get('/llms.txt', async (_req, res) => {
  const news = await listPublishedSafe(15);
  const base = siteUrl();
  const links = (pages: Page[]) => pages.map((p) => `- [${p.title}](${base}${p.path}): ${p.text}`);
  res.set('Cache-Control', 'public, max-age=600').type('text/plain').send(
    [
      '# Kuruk',
      '',
      `> ${SUMMARY}`,
      '',
      '- Empresa: do Norte do Brasil, atende o país inteiro.',
      '- Onde roda: programa para Windows 10 ou superior.',
      '- Teste grátis: 15 dias com todos os módulos, sem cartão de crédito.',
      '- Incluído em todos os planos: migração dos dados, treinamento e suporte humano.',
      '- Dados: ficam no computador do cliente; produtos e cadastros podem ser exportados em planilha.',
      '',
      '## Planos',
      '',
      ...getCommercialPlans().map(planLine),
      '',
      '## Produtos por tipo de negócio',
      '',
      ...links(PRODUCTS),
      '',
      '## Recursos',
      '',
      ...links(FEATURES),
      '',
      '## Vídeos',
      '',
      ...SITE_VIDEOS.map((v) => `- [${v.title}](https://www.youtube.com/watch?v=${v.youtubeId}): ${v.text}`),
      '',
      ...(news.length
        ? ['## Publicações recentes', '', ...news.map((p) => `- [${p.title}](${base}/novidades/${p.slug}): ${kindLabel(p.kind)}. ${p.summary ?? ''}`.trim()), '']
        : []),
      '## Ajuda e contato',
      '',
      ...links(HELP),
      '',
    ].join('\n'),
  );
});

export default router;
