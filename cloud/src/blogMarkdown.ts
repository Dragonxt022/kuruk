import { SITE_VIDEOS } from './siteVideos';

/**
 * Texto dos artigos (Markdown simples) → HTML do site e do e-mail.
 *
 * Tudo é escapado antes de virar HTML e só entram endereços http(s), mailto ou internos:
 * quem escreve é a equipe, mas rascunhos automáticos trazem texto de fora (YouTube, GitHub).
 *
 * Aceita: ## título, ### subtítulo, **negrito**, *itálico*, `código`, [link](url),
 * ![descrição](imagem), listas com - ou 1., > citação, --- e, sozinho na linha, um
 * endereço do YouTube, que vira o player do site.
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Código do vídeo em qualquer formato de endereço do YouTube, ou null. */
export function youtubeId(value: unknown): string | null {
  const s = String(value ?? '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  return (
    /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})(?:[?&#/]\S*)?$/.exec(s)?.[1] ?? null
  );
}

/** Linha só com um endereço do YouTube (um texto de 11 letras não conta). */
function videoLine(line: string): string | null {
  return /^\s*https?:/.test(line) ? youtubeId(line) : null;
}

function safeUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(url);
}

/** Marca dos trechos guardados; fica fora do texto porque `inline` remove a do original. */
const MARK = '\uE000';

function inline(text: string): string {
  // Endereços e código saem do texto antes do negrito/itálico, para um "_" ou "*" dentro
  // deles não virar marcação.
  const kept: string[] = [];
  const keep = (html: string) => `${MARK}${kept.push(html) - 1}${MARK}`;
  const open = (url: string) => {
    const external = /^https?:/i.test(url) ? ' target="_blank" rel="noopener"' : '';
    return keep(`<a href="${escapeHtml(url)}"${external}>`);
  };
  let s = text.split(MARK).join('');
  s = s.replace(/`([^`]+)`/g, (_m, c: string) => keep(`<code>${escapeHtml(c)}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt: string, url: string) =>
    safeUrl(url) ? keep(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy">`) : m);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t: string, url: string) => (safeUrl(url) ? `${open(url)}${t}${keep('</a>')}` : m));
  s = s.replace(/https?:\/\/[^\s<>()\uE000]*[^\s<>().,;:!?\uE000]/g, (url) => `${open(url)}${keep(escapeHtml(url))}${keep('</a>')}`);
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*\s](?:[^*]*[^*\s])?)\*/g, '<em>$1</em>');
  return s.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => kept[Number(i)]);
}

function videoBlock(id: string): string {
  // Vídeos do site têm capa própria; os outros ficam sem, para não chamar o YouTube antes do clique.
  const known = SITE_VIDEOS.find((v) => v.youtubeId === id);
  const title = escapeHtml(known?.title ?? 'Assistir ao vídeo');
  return (
    `<div class="video-box"><a class="video-play${known ? '' : ' post-video'}" href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener"` +
    ` data-video="${id}" data-title="${title}" aria-label="${title}">${known ? `<img src="/img/videos/${known.slug}.jpg" alt="" width="960" height="540" loading="lazy">` : ''}<span class="video-btn" aria-hidden="true">` +
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg></span>' +
    `${known ? '' : '<span>Assistir ao vídeo</span>'}</a></div>`
  );
}

const BLOCK_START = /^(#{1,6}\s|>|\s*[-*]\s|\s*\d+[.)]\s|---+\s*$)/;

export function renderBlogMarkdown(md: string): string {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  const take = (re: RegExp) => {
    const items: string[] = [];
    while (i < lines.length && re.test(lines[i])) items.push(lines[i++].replace(re, ''));
    return items;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const video = videoLine(line);
    if (video) {
      out.push(videoBlock(video));
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      // O h1 da página é o título do artigo.
      const level = Math.min(4, Math.max(2, heading[1].length));
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
    } else if (/^---+\s*$/.test(line)) {
      out.push('<hr>');
      i++;
    } else if (/^>/.test(line)) {
      out.push(`<blockquote>${renderBlogMarkdown(take(/^>\s?/).join('\n'))}</blockquote>`);
    } else if (/^\s*[-*]\s/.test(line)) {
      out.push(`<ul>${take(/^\s*[-*]\s+/).map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`);
    } else if (/^\s*\d+[.)]\s/.test(line)) {
      out.push(`<ol>${take(/^\s*\d+[.)]\s+/).map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`);
    } else {
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i]) && !videoLine(lines[i])) buf.push(lines[i++]);
      out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('\n');
}

/** Primeiro parágrafo em texto puro, para o resumo quando ninguém escreveu um. */
export function firstText(md: string, max = 200): string {
  const line = String(md ?? '').split('\n').map((l) => l.trim()).find((l) => l && !BLOCK_START.test(l) && !videoLine(l) && !l.startsWith('!['));
  const plain = (line ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`]/g, '');
  return plain.length > max ? `${plain.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : plain;
}
