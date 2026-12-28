import { buildEntry, cleanTitle, type BuildContext, type RawEnclosure } from '../build';
import { LIMITS, type NormalizedEntry, type NormalizedFeed } from '../schema';
import { resolveUrl } from '../urls';
import { mediaEnclosures } from './media';
import { NS, attr, child, childrenNamed, html, text, xmlBase, type XmlNode } from '../xml';

/** Atom 1.0 and the older 0.3 namespace; undeclared `<feed>` documents read the same way. */
const ATOM_NS = [NS.atom, NS.atom03, ''] as const;

type ContentMode = 'text' | 'html' | 'xhtml';

/** Atom content modes: `type` (1.0) or `mode` (0.3). Unknown types are treated as text. */
function modeOf(node: XmlNode | undefined): ContentMode {
  const type = (attr(node, 'type') ?? '').toLowerCase();
  const mode = (attr(node, 'mode') ?? '').toLowerCase();
  if (type === 'xhtml' || type === 'application/xhtml+xml' || mode === 'xml') return 'xhtml';
  if (type === 'html' || type === 'text/html' || mode === 'escaped') return 'html';
  return 'text';
}

function content(node: XmlNode | undefined): string | null {
  if (!node) return null;
  // `src` content lives elsewhere; it is the article's link, not its text.
  if (attr(node, 'src')) return null;
  const type = (attr(node, 'type') ?? '').toLowerCase();
  const isMedia =
    type !== '' &&
    !['text', 'html', 'xhtml'].includes(type) &&
    !type.startsWith('text/') &&
    !type.includes('xml');
  if (isMedia || attr(node, 'mode')?.toLowerCase() === 'base64') return null;
  return html(node, modeOf(node));
}

function alternate(node: XmlNode, base: string | null): string | null {
  const links = childrenNamed(node, 'link', ATOM_NS);
  const pick =
    links.find(
      (l) =>
        (attr(l, 'rel') ?? 'alternate') === 'alternate' &&
        (attr(l, 'type') ?? 'text/html').includes('html'),
    ) ?? links.find((l) => (attr(l, 'rel') ?? 'alternate') === 'alternate');
  return pick ? resolveUrl(attr(pick, 'href'), xmlBase(pick, base)) : null;
}

function personName(node: XmlNode | undefined): string | null {
  if (!node) return null;
  return text(child(node, 'name', ATOM_NS)) ?? text(node);
}

function readEntry(
  entry: XmlNode,
  base: string | null,
  declaredBase: string | null,
  feedAuthor: string | null,
  ctx: BuildContext,
): NormalizedEntry | null {
  const entryBase = xmlBase(entry, base);
  const entryDeclared = xmlBase(entry, declaredBase);
  const contentNode = child(entry, 'content', ATOM_NS);
  const summaryNode = child(entry, 'summary', ATOM_NS);
  const titleNode = child(entry, 'title', ATOM_NS);
  const enclosures: RawEnclosure[] = childrenNamed(entry, 'link', ATOM_NS)
    .filter((l) => attr(l, 'rel') === 'enclosure')
    .map((l) => ({
      url: attr(l, 'href'),
      mimeType: attr(l, 'type'),
      length: attr(l, 'length'),
      duration: null,
    }));
  enclosures.push(...mediaEnclosures(entry));
  const mediaDescription = childrenNamed(entry, 'group', NS.media)
    .map((g) => html(child(g, 'description', NS.media), 'text'))
    .find(Boolean);

  return buildEntry(
    {
      guid: text(child(entry, 'id', ATOM_NS)),
      url: alternate(entry, entryBase),
      title: modeOf(titleNode) === 'text' ? text(titleNode) : html(titleNode, modeOf(titleNode)),
      titleIsHtml: modeOf(titleNode) !== 'text',
      author:
        personName(child(entry, 'author', ATOM_NS)) ??
        text(child(entry, 'creator', NS.dc)) ??
        feedAuthor,
      published:
        text(child(entry, 'published', ATOM_NS)) ??
        text(child(entry, 'issued', ATOM_NS)) ??
        text(child(entry, 'created', ATOM_NS)),
      updated: text(child(entry, 'updated', ATOM_NS)) ?? text(child(entry, 'modified', ATOM_NS)),
      summaryHtml: content(summaryNode) ?? mediaDescription ?? null,
      contentHtml: content(contentNode),
      enclosures,
      base: entryBase,
      htmlBase: xmlBase(contentNode ?? summaryNode ?? entry, entryDeclared),
    },
    ctx,
  );
}

export function readAtom(root: XmlNode, feedUrl: string | null, ctx: BuildContext): NormalizedFeed {
  const base = xmlBase(root, feedUrl);
  const declaredBase = xmlBase(root, null);
  const feedAuthor = personName(child(root, 'author', ATOM_NS));
  const entries: NormalizedEntry[] = [];
  for (const entry of childrenNamed(root, 'entry', ATOM_NS)) {
    if (entries.length >= LIMITS.maxEntries) break;
    const built = readEntry(entry, base, declaredBase, feedAuthor, ctx);
    if (built) entries.push(built);
  }
  const titleNode = child(root, 'title', ATOM_NS);
  const subtitle = child(root, 'subtitle', ATOM_NS) ?? child(root, 'tagline', ATOM_NS);
  return {
    format: 'atom',
    title: cleanTitle(
      modeOf(titleNode) === 'text' ? text(titleNode) : html(titleNode, modeOf(titleNode)),
      modeOf(titleNode) !== 'text',
    ),
    siteUrl: alternate(root, base),
    description:
      cleanTitle(html(subtitle, modeOf(subtitle)), modeOf(subtitle) !== 'text')?.slice(0, 10_000) ??
      null,
    lang: (root.el.attribs['xml:lang'] ?? null)?.slice(0, 35) ?? null,
    iconUrl: resolveUrl(
      text(child(root, 'icon', ATOM_NS)) ?? text(child(root, 'logo', ATOM_NS)),
      base,
    ),
    updatePeriodSeconds: null,
    entries,
  };
}
