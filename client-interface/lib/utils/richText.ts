import { looksLikeHtml } from './html';

/**
 * Turn stored submission/feedback content into safe display HTML.
 *  - Rich-editor output (already HTML) is sanitized (strip scripts / event
 *    handlers / javascript: URIs) so user content can't run code in a reviewer's
 *    browser.
 *  - Legacy plain-text / markdown is converted to formatted HTML so old
 *    submissions (e.g. "**Counter App**") render properly instead of showing raw
 *    asterisks.
 */

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'sub', 'sup', 'mark',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'hr', 'span', 'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'img',
]);

const DROP_SUBTREE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
  'form', 'input', 'button', 'textarea', 'select', 'option', 'svg', 'math', 'template', 'noscript',
]);

function isSafeUrl(raw: string, allowRelative: boolean): boolean {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f\s]+/g, '').toLowerCase();
  if (!cleaned) return false;
  if (allowRelative && (cleaned.startsWith('/') || cleaned.startsWith('#')) && !cleaned.startsWith('//')) {
    return true;
  }
  return cleaned.startsWith('https://') || cleaned.startsWith('http://') || cleaned.startsWith('mailto:');
}

function sanitizeNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROP_SUBTREE_TAGS.has(tag)) return null;

  if (!ALLOWED_TAGS.has(tag)) {
    const frag = doc.createDocumentFragment();
    Array.from(el.childNodes).forEach((child) => {
      const cleanChild = sanitizeNode(child, doc);
      if (cleanChild) frag.appendChild(cleanChild);
    });
    return frag;
  }

  const out = doc.createElement(tag);
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    if (isSafeUrl(href, true)) {
      out.setAttribute('href', href.trim());
    }
    if (el.getAttribute('target') === '_blank') {
      out.setAttribute('target', '_blank');
      out.setAttribute('rel', 'noopener noreferrer');
    }
  } else if (tag === 'img') {
    const src = el.getAttribute('src') || '';
    if (!isSafeUrl(src, false)) return null;
    out.setAttribute('src', src.trim());
    const alt = el.getAttribute('alt');
    if (alt) out.setAttribute('alt', alt);
    const title = el.getAttribute('title');
    if (title) out.setAttribute('title', title);
  } else if (tag === 'td' || tag === 'th') {
    const colspan = el.getAttribute('colspan');
    const rowspan = el.getAttribute('rowspan');
    if (colspan && /^\d+$/.test(colspan)) out.setAttribute('colspan', colspan);
    if (rowspan && /^\d+$/.test(rowspan)) out.setAttribute('rowspan', rowspan);
  }

  Array.from(el.childNodes).forEach((child) => {
    const cleanChild = sanitizeNode(child, doc);
    if (cleanChild) out.appendChild(cleanChild);
  });
  return out;
}

export function sanitizeHtml(html: string): string {
  const input = String(html ?? '');
  if (!input) return '';

  if (typeof DOMParser !== 'undefined') {
    const parsed = new DOMParser().parseFromString(input, 'text/html');
    const container = parsed.createElement('div');
    Array.from(parsed.body.childNodes).forEach((child) => {
      const clean = sanitizeNode(child, parsed);
      if (clean) container.appendChild(clean);
    });
    return container.innerHTML;
  }

  // SSR / Node fallback (no DOMParser): strip active-element subtrees and all
  // HTML tags to plain escaped text so unsanitized markup never renders server-side.
  const withoutDangerous = input
    .replace(/<(script|style|iframe|object|embed|svg|math|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '');
  return esc(withoutDangerous);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Inline markdown: bold, italic (underscore only — '*' is too ambiguous when
 *  people use it as a bullet), inline code, links and bare URLs. */
function inline(s: string): string {
  return s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}

export function mdLiteToHtml(text: string): string {
  const lines = esc(text).replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  const ul = (l: string) => /^\s*[-*+]\s+/.test(l);
  const ol = (l: string) => /^\s*\d+\.\s+/.test(l);

  while (i < lines.length) {
    if (!lines[i].trim()) { i += 1; continue; }

    const h = lines[i].match(/^(#{1,4})\s+(.*)$/);
    if (h) { const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); i += 1; continue; }

    if (ul(lines[i]) || ol(lines[i])) {
      const ordered = ol(lines[i]);
      const items: string[] = [];
      while (i < lines.length && (ul(lines[i]) || ol(lines[i]))) {
        items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }

    // paragraph: gather consecutive plain lines (single newline → <br>)
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !ul(lines[i]) && !ol(lines[i]) && !/^#{1,4}\s/.test(lines[i])) {
      para.push(inline(lines[i]));
      i += 1;
    }
    out.push(`<p>${para.join('<br/>')}</p>`);
  }
  return out.join('');
}

export function renderRichContent(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return looksLikeHtml(s) ? sanitizeHtml(s) : mdLiteToHtml(s);
}
