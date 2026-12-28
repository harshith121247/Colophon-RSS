import { JSDOM } from 'jsdom';

const ALLOWED_ELEMENTS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'iframe',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'picture',
  'pre',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'small',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'var',
  'wbr',
]);
const URL_ATTRS = new Set(['href', 'src', 'cite']);
const PROXIED = /^\/api\/img\/k1\/[\w-]{43}\/[\w-]+$/;
const EMBED = /^https:\/\/(?:www\.youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/)/;

/** Every reason a sanitized document could still be dangerous. Empty means safe. */
export function problems(html: string): string[] {
  const found: string[] = [];
  const { window } = new JSDOM(`<body>${html}</body>`);
  const { document } = window;
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const tag = el.localName;
    if (!ALLOWED_ELEMENTS.has(tag) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      found.push(`element <${tag}>`);
    }
    for (const attr of Array.from(el.attributes)) {
      const value = attr.value.trim().toLowerCase();
      if (attr.name.startsWith('on')) found.push(`handler ${attr.name}`);
      if (
        ['style', 'id', 'name', 'class', 'srcdoc', 'background', 'action', 'formaction'].includes(
          attr.name,
        )
      ) {
        found.push(`attribute ${attr.name}`);
      }
      const urlLike = URL_ATTRS.has(attr.name) || attr.name === 'srcset';
      if (urlLike && /(?:java|vb)script:|data:/.test(value.replace(/\s/g, ''))) {
        found.push(`scheme in ${attr.name}`);
      }
      if (URL_ATTRS.has(attr.name)) {
        const ok =
          (tag === 'img' && attr.name === 'src' && PROXIED.test(attr.value)) ||
          (tag === 'iframe' && attr.name === 'src' && EMBED.test(attr.value)) ||
          (attr.name !== 'src' && /^(?:https?:|mailto:)/i.test(attr.value));
        if (!ok) found.push(`${tag}[${attr.name}]=${attr.value.slice(0, 40)}`);
      }
      if (attr.name === 'srcset') {
        for (const part of attr.value.split(/,\s+/)) {
          if (!PROXIED.test(part.split(/\s+/)[0] ?? '')) found.push(`srcset ${part.slice(0, 40)}`);
        }
      }
    }
  }
  window.close();
  return found;
}
