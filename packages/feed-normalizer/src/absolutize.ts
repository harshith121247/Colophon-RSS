import render from 'dom-serializer';
import { isTag, type AnyNode } from 'domhandler';
import { parseDocument } from 'htmlparser2';

/** Attributes that hold a single URL, by element. */
const URL_ATTRIBUTES: Record<string, readonly string[]> = {
  a: ['href'],
  area: ['href'],
  img: ['src', 'longdesc'],
  source: ['src'],
  video: ['src', 'poster'],
  audio: ['src'],
  track: ['src'],
  iframe: ['src'],
  embed: ['src'],
  object: ['data'],
  blockquote: ['cite'],
  q: ['cite'],
  ins: ['cite'],
  del: ['cite'],
};

const HAS_URL_ATTRIBUTE = /\s(?:href|src|srcset|poster|cite|data|longdesc)\s*=/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function resolve(value: string, base: string): string {
  const trimmed = value.trim();
  // Absolute URLs, fragments, and anything unparsable are left exactly as they were.
  if (trimmed === '' || HAS_SCHEME.test(trimmed) || trimmed.startsWith('#')) return value;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return value;
  }
}

function resolveSrcset(value: string, base: string): string {
  return value
    .split(',')
    .map((candidate) => {
      const [url = '', ...descriptor] = candidate.trim().split(/\s+/);
      return [resolve(url, base), ...descriptor].join(' ');
    })
    .join(', ');
}

function walk(nodes: AnyNode[], base: string, depth: number): void {
  if (depth > 64) return;
  for (const node of nodes) {
    if (!isTag(node)) continue;
    const name = node.name.toLowerCase();
    for (const attribute of URL_ATTRIBUTES[name] ?? []) {
      const value = node.attribs[attribute];
      if (value !== undefined) node.attribs[attribute] = resolve(value, base);
    }
    if ((name === 'img' || name === 'source') && node.attribs.srcset !== undefined) {
      node.attribs.srcset = resolveSrcset(node.attribs.srcset, base);
    }
    walk(node.children, base, depth + 1);
  }
}

/**
 * Makes relative links and image sources in article HTML absolute. Only the parser knows the
 * right base (Atom can set `xml:base` on the content element itself), and once the article
 * is shown inside Colophon a relative link would point at us instead of the author's site.
 * Text is passed through undecoded; only relative URL attributes change.
 */
export function absolutizeHtml(html: string, base: string | null): string {
  if (!base || !HAS_URL_ATTRIBUTE.test(html)) return html;
  const doc = parseDocument(html, { decodeEntities: false });
  walk(doc.children, base, 0);
  return render(doc, { decodeEntities: false, encodeEntities: false });
}
