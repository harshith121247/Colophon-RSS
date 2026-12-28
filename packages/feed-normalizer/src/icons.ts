import { isTag, type AnyNode, type Element } from 'domhandler';
import { decodeHTML } from 'entities';
import { parseDocument } from 'htmlparser2';
import { resolveUrl } from './urls';

/** Where Apple's devices look when a page names no icon; many websites keep one there. */
export const DEFAULT_ICON_PATH = '/apple-touch-icon.png';

/** The size we would like: sharp at 16–20 px on dense screens, and still a small file. */
const WANTED = 64;

function walk(nodes: AnyNode[], visit: (el: Element) => void, depth = 0): void {
  if (depth > 64) return;
  for (const n of nodes) {
    if (!isTag(n)) continue;
    visit(n);
    walk(n.children, visit, depth + 1);
  }
}

/** Lower is better: just big enough beats too big, which beats too small. */
function badness(size: number | null, apple: boolean): number {
  const s = size ?? (apple ? 180 : 16);
  return s >= WANTED ? s - WANTED : 10_000 + (WANTED - s);
}

/**
 * Icons a page names for itself, best first. SVG and ICO files are left out: the image
 * proxy serves neither (SVG can carry scripts). Ends with the usual place for one.
 */
export function discoverIcons(htmlText: string, pageUrl: string): string[] {
  const doc = parseDocument(htmlText.slice(0, 2_000_000), { decodeEntities: false });
  let base = pageUrl;
  const links: Element[] = [];
  walk(doc.children, (el) => {
    const name = el.name.toLowerCase();
    if (name === 'base' && el.attribs.href)
      base = resolveUrl(decodeHTML(el.attribs.href), pageUrl) ?? base;
    if (name === 'link') links.push(el);
  });
  const found: { url: string; score: number }[] = [];
  for (const link of links) {
    const rel = (link.attribs.rel ?? '').toLowerCase().split(/\s+/);
    const apple = rel.some((r) => r.startsWith('apple-touch-icon'));
    if (!apple && !rel.includes('icon')) continue;
    const url = resolveUrl(decodeHTML(link.attribs.href ?? ''), base);
    if (!url || /svg|x-icon|vnd\.microsoft/i.test(link.attribs.type ?? '')) continue;
    if (/\.(?:svg|ico)$/i.test(new URL(url).pathname)) continue;
    const size = /^(\d{1,4})x\d/i.exec((link.attribs.sizes ?? '').trim())?.[1];
    found.push({ url, score: badness(size ? Number(size) : null, apple) });
  }
  found.sort((a, b) => a.score - b.score);
  const usual = resolveUrl(DEFAULT_ICON_PATH, pageUrl);
  return [...new Set([...found.map((f) => f.url), ...(usual ? [usual] : [])])];
}
