/**
 * OPML import and export.
 *
 * Reading is forgiving, because every reader app writes OPML a little differently: Feedly
 * and Inoreader nest feeds one level in folders and set both `title` and `text`;
 * NetNewsWire sets only `text`; some apps lower-case `xmlurl`, use `url` for the feed, put
 * folders in a `category` attribute instead of nesting, or list a site with no feed address
 * at all. It uses the same safe XML reader as feeds, so DTDs and entities never expand.
 *
 * Colophon folders nest one level, so deeper folders are flattened into their second
 * level ("Tech / Rust / Async" becomes "Tech" › "Rust / Async").
 */
import { escapeUTF8 } from 'entities';
import { decodeFeedBytes } from './encoding';
import {
  MAX_PARSE_DEPTH,
  attr,
  child,
  children,
  exceedsNesting,
  parseXml,
  rootNode,
  text,
  type XmlNode,
} from './xml';

export interface OpmlFeed {
  /** The name the other app showed, if any. */
  title: string | null;
  /** The feed's address; null for a site listed without one (it needs discovery). */
  xmlUrl: string | null;
  htmlUrl: string | null;
  /** Folder path, outermost first: none, one, or a folder and its subfolder. */
  folders: string[];
}

export type OpmlParseResult =
  { ok: true; title: string | null; feeds: OpmlFeed[] } | { ok: false; message: string };

const MAX_NAME = 100;

function clean(value: string | null): string | null {
  if (value === null) return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed === '' ? null : collapsed;
}

function folderPath(path: string[]): string[] {
  const parts = path.map((p) => p.slice(0, MAX_NAME));
  if (parts.length <= 2) return parts;
  const [top = '', ...rest] = parts;
  return [top, rest.join(' / ').slice(0, MAX_NAME)];
}

/** `category="/Tech/Rust,/News"` → ["Tech", "Rust"] (the first one; feeds live in one folder). */
function categoryPath(category: string | null): string[] {
  const first = clean(category)?.split(',')[0] ?? '';
  return first
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

/** Reads an OPML file. Never throws; feeds are returned in file order, each address once. */
export function parseOpml(
  input: Uint8Array | string,
  contentType?: string | null,
): OpmlParseResult {
  const source = typeof input === 'string' ? input : decodeFeedBytes(input, contentType).text;
  if (exceedsNesting(source, MAX_PARSE_DEPTH)) {
    return { ok: false, message: 'This file is nested too deeply to be an OPML file.' };
  }
  const root = parseXml(source);
  if (!root) return { ok: false, message: 'This file is empty or isn’t XML.' };
  const opml = rootNode(root);
  if (opml.local !== 'opml') return { ok: false, message: 'This file isn’t an OPML file.' };

  const feeds: OpmlFeed[] = [];
  const seen = new Set<string>();
  const add = (feed: OpmlFeed) => {
    const key = feed.xmlUrl ?? `site:${feed.htmlUrl ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    feeds.push(feed);
  };

  const walk = (node: XmlNode, path: string[]) => {
    for (const outline of children(node)) {
      if (outline.local !== 'outline') continue;
      const name = clean(attr(outline, 'title')) ?? clean(attr(outline, 'text'));
      const type = clean(attr(outline, 'type'))?.toLowerCase() ?? null;
      const xmlUrl =
        clean(attr(outline, 'xmlUrl')) ??
        (type === 'rss' || type === 'atom' ? clean(attr(outline, 'url')) : null);
      const htmlUrl =
        clean(attr(outline, 'htmlUrl')) ?? (type === 'link' ? clean(attr(outline, 'url')) : null);
      const nested = children(outline).some((c) => c.local === 'outline');

      if (xmlUrl || (htmlUrl && !nested)) {
        const folders = folderPath(
          path.length > 0 ? path : categoryPath(attr(outline, 'category')),
        );
        add({ title: name, xmlUrl, htmlUrl, folders });
      } else if (nested) {
        walk(outline, [...path, name ?? 'Untitled']);
      }
      // Anything else (an empty folder, a note) carries nothing to import.
    }
  };

  walk(child(opml, 'body') ?? opml, []);
  const head = child(opml, 'head');
  return { ok: true, title: clean(text(head ? child(head, 'title') : undefined)), feeds };
}

// ---- Export ----

export interface OpmlExportFeed {
  title: string;
  xmlUrl: string;
  htmlUrl: string | null;
}

export interface OpmlExportFolder {
  title: string;
  feeds: OpmlExportFeed[];
  folders: OpmlExportFolder[];
}

export interface OpmlExport {
  title: string;
  createdAt: Date;
  /** Feeds outside any folder. */
  feeds: OpmlExportFeed[];
  folders: OpmlExportFolder[];
}

/** Characters XML 1.0 forbids outright; a feed title with a stray control byte must not break the file. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

const esc = (value: string) => escapeUTF8(value.replace(INVALID_XML, ''));

function feedLine(feed: OpmlExportFeed, indent: string): string {
  const html = feed.htmlUrl ? ` htmlUrl="${esc(feed.htmlUrl)}"` : '';
  return `${indent}<outline type="rss" text="${esc(feed.title)}" title="${esc(feed.title)}" xmlUrl="${esc(feed.xmlUrl)}"${html}/>`;
}

function folderLines(folder: OpmlExportFolder, indent: string): string[] {
  return [
    `${indent}<outline text="${esc(folder.title)}" title="${esc(folder.title)}">`,
    ...folder.folders.flatMap((f) => folderLines(f, `${indent}  `)),
    ...folder.feeds.map((f) => feedLine(f, `${indent}  `)),
    `${indent}</outline>`,
  ];
}

/** Writes OPML 2.0 that Feedly, Inoreader, NetNewsWire and Colophon itself all read. */
export function writeOpml(doc: OpmlExport): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${esc(doc.title)}</title>`,
    `    <dateCreated>${doc.createdAt.toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
    ...doc.folders.flatMap((f) => folderLines(f, '    ')),
    ...doc.feeds.map((f) => feedLine(f, '    ')),
    '  </body>',
    '</opml>',
    '',
  ].join('\n');
}
