import { isTag, type AnyNode, type Element } from 'domhandler';
import { decodeHTML } from 'entities';
import { parseDocument } from 'htmlparser2';
import { resolveUrl } from './urls';

export interface DiscoveredFeed {
  url: string;
  title: string | null;
  type: 'rss' | 'atom' | 'json' | 'unknown';
}

const FEED_TYPES: Record<string, DiscoveredFeed['type']> = {
  'application/rss+xml': 'rss',
  'application/rdf+xml': 'rss',
  'application/atom+xml': 'atom',
  'application/feed+json': 'json',
  'application/json': 'json',
  'text/xml': 'unknown',
  'application/xml': 'unknown',
};

/**
 * Where feeds usually live when a page does not advertise one, most common first. The
 * subscribe flow (Phase 6) tries these through the safe fetcher.
 */
export const COMMON_FEED_PATHS = [
  '/feed',
  '/rss.xml',
  '/feed.xml',
  '/atom.xml',
  '/index.xml',
  '/rss',
  '/feed.json',
  '/blog/feed',
  '/blog/rss.xml',
] as const;

function walk(nodes: AnyNode[], visit: (el: Element) => void, depth = 0): void {
  if (depth > 64) return;
  for (const n of nodes) {
    if (!isTag(n)) continue;
    visit(n);
    walk(n.children, visit, depth + 1);
  }
}

/**
 * Feeds a web page advertises with `<link rel="alternate" type="…">` (and the rarer
 * `rel="feed"`), resolved against `<base href>` or the page URL, de-duplicated, in page
 * order. Comment and per-category feeds are kept; the subscribe UI lets people choose.
 */
export function discoverFeeds(htmlText: string, pageUrl: string): DiscoveredFeed[] {
  const doc = parseDocument(htmlText.slice(0, 2_000_000), { decodeEntities: false });
  let base = pageUrl;
  const links: Element[] = [];
  walk(doc.children, (el) => {
    if (el.name.toLowerCase() === 'base' && el.attribs.href) {
      base = resolveUrl(decodeHTML(el.attribs.href), pageUrl) ?? base;
    }
    if (el.name.toLowerCase() === 'link') links.push(el);
  });
  const seen = new Set<string>();
  const found: DiscoveredFeed[] = [];
  for (const link of links) {
    const rel = (link.attribs.rel ?? '').toLowerCase().split(/\s+/);
    const type = (link.attribs.type ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
    const isAlternateFeed = rel.includes('alternate') && type in FEED_TYPES;
    if (!isAlternateFeed && !rel.includes('feed')) continue;
    const url = resolveUrl(decodeHTML(link.attribs.href ?? ''), base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = link.attribs.title ? decodeHTML(link.attribs.title).trim() || null : null;
    found.push({ url, title, type: FEED_TYPES[type] ?? 'unknown' });
  }
  return found;
}
