import { decodeFeedBytes } from './encoding';
import { readAtom } from './formats/atom';
import { isJsonFeed, readJsonFeed } from './formats/json-feed';
import { readRss } from './formats/rss';
import {
  normalizedFeedSchema,
  type FeedParseError,
  type NormalizedFeed,
  type ParseResult,
} from './schema';
import { MAX_PARSE_DEPTH, NS, exceedsNesting, parseXml, rootNode } from './xml';

export interface ParseOptions {
  /** The URL the feed was fetched from; base for relative links. */
  url?: string | null;
  /** The HTTP Content-Type header (charset and JSON detection). */
  contentType?: string | null;
  /** When the feed was fetched; dates beyond this are clamped. */
  fetchedAt: Date;
}

const fail = (reason: FeedParseError['reason'], message: string): ParseResult => ({
  ok: false,
  error: { code: 'parse', reason, message },
});

function finish(feed: NormalizedFeed): ParseResult {
  // Belt and braces: the readers build valid output, and the schema proves it.
  const checked = normalizedFeedSchema.safeParse(feed);
  return checked.success
    ? { ok: true, feed: checked.data }
    : fail('invalid_output', checked.error.message.slice(0, 500));
}

/**
 * Parses RSS 0.9x/1.0/2.0, Atom 0.3/1.0, or JSON Feed 1.x into the canonical shape.
 * Never throws: anything unreadable comes back as a `parse` error value.
 */
export function parseFeed(input: Uint8Array | string, options: ParseOptions): ParseResult {
  try {
    const textValue =
      typeof input === 'string'
        ? input.replace(/^\uFEFF/, '')
        : decodeFeedBytes(input, options.contentType).text;
    const trimmed = textValue.trimStart();
    if (trimmed === '') return fail('empty', 'The response was empty');
    const ctx = { fetchedAt: options.fetchedAt };
    const url = options.url ?? null;

    const looksJson = trimmed.startsWith('{') || /json/i.test(options.contentType ?? '');
    if (looksJson) {
      let doc: unknown;
      try {
        doc = JSON.parse(trimmed);
      } catch {
        return fail('invalid_json', 'The response is not valid JSON');
      }
      if (!isJsonFeed(doc)) return fail('not_a_feed', 'JSON, but not a JSON Feed');
      return finish(readJsonFeed(doc, url, ctx));
    }

    // The XML library's cost grows with depth × tags; refuse absurd nesting before it runs.
    if (exceedsNesting(trimmed, MAX_PARSE_DEPTH))
      return fail('too_deep', `Elements nested more than ${String(MAX_PARSE_DEPTH)} deep`);
    const rootEl = parseXml(trimmed);
    if (!rootEl) return fail('not_a_feed', 'No XML document found');
    const root = rootNode(rootEl);
    if (root.local === 'rss') return finish(readRss(root, url, ctx, 'rss'));
    if (root.local === 'rdf') return finish(readRss(root, url, ctx, 'rdf'));
    if (root.local === 'feed' && (root.ns === NS.atom || root.ns === NS.atom03 || root.ns === '')) {
      return finish(readAtom(root, url, ctx));
    }
    if (root.local === 'html') return fail('not_a_feed', 'This is a web page, not a feed');
    return fail('not_a_feed', `Unrecognized document <${root.el.name}>`);
  } catch (err) {
    // A reader bug must never take down a worker; report it as an unreadable feed.
    return fail('not_a_feed', err instanceof Error ? err.message.slice(0, 200) : 'Unreadable feed');
  }
}
