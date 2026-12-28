import {
  buildEntry,
  cleanTitle,
  updatePeriodSeconds,
  type BuildContext,
  type RawEnclosure,
} from '../build';
import { LIMITS, type NormalizedEntry, type NormalizedFeed } from '../schema';
import { resolveUrl } from '../urls';
import { mediaEnclosures } from './media';
import { NS, attr, child, childrenNamed, html, text, xmlBase, type XmlNode } from '../xml';

/** RSS 0.9x/2.0 elements carry no namespace; RSS 1.0 (RDF) and 0.90 use their own. */
const RSS_NS = ['', NS.rss10, NS.rss09] as const;

function readItem(
  item: XmlNode,
  base: string | null,
  declaredBase: string | null,
  ctx: BuildContext,
): NormalizedEntry | null {
  const itemBase = xmlBase(item, base);
  const guidNode = child(item, 'guid', RSS_NS);
  const guid = text(guidNode);
  // FeedBurner swaps links for its own tracking redirect and keeps the real one here.
  let link =
    text(child(item, 'origlink', NS.feedburner)) ??
    text(child(item, 'link', RSS_NS)) ??
    attr(item, 'rdf:about');
  // A permalink GUID doubles as the link when the item has none (common in old feeds).
  if (!link && guid && attr(guidNode, 'isPermaLink')?.toLowerCase() !== 'false') {
    link = /^https?:\/\//i.test(guid) ? guid : null;
  }
  // Atom links inside RSS items (some generators emit both).
  link ??= attr(child(item, 'link', NS.atom), 'href');

  const duration = text(child(item, 'duration', NS.itunes));
  const enclosures: RawEnclosure[] = [
    ...childrenNamed(item, 'enclosure', RSS_NS).map((e) => ({
      url: attr(e, 'url'),
      mimeType: attr(e, 'type'),
      length: attr(e, 'length'),
      duration,
    })),
    ...mediaEnclosures(item),
  ];

  return buildEntry(
    {
      guid,
      url: link,
      title: text(child(item, 'title', RSS_NS)) ?? text(child(item, 'title', NS.dc)),
      author:
        text(child(item, 'creator', NS.dc)) ??
        text(child(item, 'author', RSS_NS)) ??
        text(child(item, 'author', NS.itunes)),
      published: text(child(item, 'pubdate', RSS_NS)) ?? text(child(item, 'date', NS.dc)),
      updated: text(child(item, 'modified', NS.dc)),
      summaryHtml:
        html(child(item, 'description', RSS_NS)) ??
        html(child(item, 'summary', NS.itunes), 'text') ??
        html(child(item, 'description', NS.media), 'text'),
      contentHtml: html(child(item, 'encoded', NS.content)),
      enclosures,
      base: itemBase,
      htmlBase: xmlBase(item, declaredBase),
    },
    ctx,
  );
}

/** RSS 0.9x / 2.0 (`<rss>`) and RSS 1.0 / 0.90 (`<rdf:RDF>`). */
export function readRss(
  root: XmlNode,
  feedUrl: string | null,
  ctx: BuildContext,
  format: 'rss' | 'rdf',
): NormalizedFeed {
  const channel = child(root, 'channel', RSS_NS) ?? root;
  const base = xmlBase(channel, xmlBase(root, feedUrl));
  // Only bases the document itself declares (no feed URL fallback), for article HTML.
  const declaredBase = xmlBase(channel, xmlBase(root, null));
  // RSS 2.0 nests items in the channel; RSS 1.0/0.90 puts them beside it.
  const items = [
    ...childrenNamed(channel, 'item', RSS_NS),
    ...(channel === root ? [] : childrenNamed(root, 'item', RSS_NS)),
  ];

  const entries: NormalizedEntry[] = [];
  for (const item of items) {
    if (entries.length >= LIMITS.maxEntries) break;
    const entry = readItem(item, base, declaredBase, ctx);
    if (entry) entries.push(entry);
  }

  const image = child(channel, 'image', RSS_NS) ?? child(root, 'image', RSS_NS);
  const siteLink =
    text(child(channel, 'link', RSS_NS)) ??
    childrenNamed(channel, 'link', NS.atom)
      .filter((l) => (attr(l, 'rel') ?? 'alternate') === 'alternate')
      .map((l) => attr(l, 'href'))
      .find(Boolean) ??
    null;
  return {
    format,
    title: cleanTitle(
      text(child(channel, 'title', RSS_NS)) ?? text(child(channel, 'title', NS.dc)),
    ),
    siteUrl: resolveUrl(siteLink, base),
    description: text(child(channel, 'description', RSS_NS))?.slice(0, 10_000) ?? null,
    lang:
      (
        text(child(channel, 'language', RSS_NS)) ??
        text(child(channel, 'language', NS.dc)) ??
        channel.el.attribs['xml:lang'] ??
        root.el.attribs['xml:lang'] ??
        null
      )?.slice(0, 35) ?? null,
    iconUrl: resolveUrl(
      (image ? text(child(image, 'url', RSS_NS)) : null) ??
        attr(child(channel, 'image', NS.itunes), 'href'),
      base,
    ),
    updatePeriodSeconds: updatePeriodSeconds(
      text(child(channel, 'ttl', RSS_NS)),
      text(child(channel, 'updateperiod', NS.sy)),
      text(child(channel, 'updatefrequency', NS.sy)),
    ),
    entries,
  };
}
