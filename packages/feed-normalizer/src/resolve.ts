/**
 * Turns whatever a reader pastes (a feed address, a site's home page, a bare domain), or a
 * site-only line of an OPML file, into a feed address.
 *
 * This package does no I/O of its own: the caller passes in a fetcher, which in production
 * is `@colophon/fetcher` (SSRF guard, size and time limits). The shape below is the part of
 * that fetcher's contract this needs, so the real one fits without a dependency.
 */
import type { Clock } from '@colophon/contracts';
import { COMMON_FEED_PATHS, discoverFeeds } from './discovery';
import { decodeFeedBytes } from './encoding';
import { parseFeed } from './parse';

export interface FeedFetcher {
  fetch(request: {
    url: string;
  }): Promise<
    | { kind: 'ok'; finalUrl: string; body: Uint8Array; contentType: string | null }
    | { kind: 'not_modified' }
    | { kind: 'error'; errorClass: string; status: number | null }
  >;
}

export interface FoundFeed {
  url: string;
  title: string | null;
}

export type Resolution =
  | { kind: 'feed'; feed: FoundFeed }
  | { kind: 'choices'; feeds: FoundFeed[] }
  /** `message` is written for the reader. */
  | { kind: 'error'; message: string };

/** Pages are small; anything beyond this is not worth searching for <link> tags. */
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
/** Advertised feeds offered as choices, at most. */
const MAX_CHOICES = 10;

/** Adds https:// to bare domains; refuses anything that isn't a plain http(s) address. */
export function normalizeFeedInput(
  raw: string,
): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, message: 'That doesn’t look like a web address.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Only http and https addresses can be followed.' };
  }
  if (url.username || url.password) {
    return { ok: false, message: 'Addresses with a username or password can’t be followed.' };
  }
  url.hash = '';
  return { ok: true, url: url.toString() };
}

function unreachable(errorClass: string, status: number | null): string {
  switch (errorClass) {
    case 'blocked_ssrf':
    case 'invalid_url':
      return 'That address can’t be followed.';
    case 'http_4xx':
      return `That address answered “${String(status ?? 400)}”: nothing to follow there.`;
    case 'too_large':
      return 'That address returned something too large to be a feed.';
    default:
      return 'We couldn’t reach that address. Check it and try again.';
  }
}

export interface FeedResolver {
  resolve(input: string): Promise<Resolution>;
}

export function createFeedResolver(deps: { fetcher: FeedFetcher; clock: Clock }): FeedResolver {
  /** Fetches `url` and returns it if it parses as a feed. */
  async function asFeed(url: string): Promise<FoundFeed | null> {
    const result = await deps.fetcher.fetch({ url });
    if (result.kind !== 'ok') return null;
    const parsed = parseFeed(result.body, {
      url: result.finalUrl,
      contentType: result.contentType,
      fetchedAt: deps.clock.now(),
    });
    return parsed.ok ? { url: result.finalUrl, title: parsed.feed.title } : null;
  }

  return {
    async resolve(input) {
      const normalized = normalizeFeedInput(input);
      if (!normalized.ok) return { kind: 'error', message: normalized.message };
      const first = await deps.fetcher.fetch({ url: normalized.url });
      if (first.kind === 'error') {
        return { kind: 'error', message: unreachable(first.errorClass, first.status) };
      }
      if (first.kind === 'not_modified') {
        return { kind: 'error', message: 'We couldn’t read that address.' };
      }

      const parsed = parseFeed(first.body, {
        url: first.finalUrl,
        contentType: first.contentType,
        fetchedAt: deps.clock.now(),
      });
      if (parsed.ok)
        return { kind: 'feed', feed: { url: first.finalUrl, title: parsed.feed.title } };

      // A web page: use the feeds it advertises.
      const page = decodeFeedBytes(first.body.subarray(0, PAGE_MAX_BYTES), first.contentType).text;
      const advertised = discoverFeeds(page, first.finalUrl).slice(0, MAX_CHOICES);
      if (advertised.length > 1) {
        return { kind: 'choices', feeds: advertised.map((f) => ({ url: f.url, title: f.title })) };
      }
      const only = advertised[0];
      if (only) {
        const feed = await asFeed(only.url);
        if (feed) return { kind: 'feed', feed: { url: feed.url, title: feed.title ?? only.title } };
      }

      // Nothing advertised: try the usual places one at a time, stopping at the first feed.
      const origin = new URL(first.finalUrl).origin;
      for (const path of COMMON_FEED_PATHS) {
        const feed = await asFeed(`${origin}${path}`);
        if (feed) return { kind: 'feed', feed };
      }
      return { kind: 'error', message: 'We couldn’t find a feed at that address.' };
    },
  };
}
