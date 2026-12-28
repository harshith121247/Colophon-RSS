import { FakeClock } from '@colophon/testing';
import { describe, expect, it } from 'vitest';
import { createFeedResolver, normalizeFeedInput, type FeedFetcher } from './resolve';

const RSS = (title: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://site.test/</link>` +
  `<item><guid>1</guid><title>Hello</title><link>https://site.test/1</link></item></channel></rss>`;

const page = (links: string) => `<!doctype html><html><head>${links}</head><body>Hi</body></html>`;

/** A fetcher that answers from a map of URL → body; anything else is a 404. */
function fakeFetcher(pages: Record<string, { body: string; type?: string; finalUrl?: string }>) {
  const asked: string[] = [];
  const fetcher: FeedFetcher = {
    fetch(request) {
      asked.push(request.url);
      const hit = pages[request.url];
      if (!hit) return Promise.resolve({ kind: 'error', errorClass: 'http_4xx', status: 404 });
      return Promise.resolve({
        kind: 'ok',
        finalUrl: hit.finalUrl ?? request.url,
        body: Buffer.from(hit.body),
        contentType: hit.type ?? 'text/html; charset=utf-8',
      });
    },
  };
  return { fetcher, asked };
}

const resolver = (pages: Parameters<typeof fakeFetcher>[0]) => {
  const fake = fakeFetcher(pages);
  return { ...fake, r: createFeedResolver({ fetcher: fake.fetcher, clock: new FakeClock() }) };
};

describe('feed resolver', () => {
  it('accepts a feed address as is, keeping where it redirected to', async () => {
    const { r } = resolver({
      'https://site.test/rss': {
        body: RSS('Site'),
        type: 'application/rss+xml',
        finalUrl: 'https://site.test/feed.xml',
      },
    });
    expect(await r.resolve('site.test/rss')).toEqual({
      kind: 'feed',
      feed: { url: 'https://site.test/feed.xml', title: 'Site' },
    });
  });

  it('follows the one feed a page advertises', async () => {
    const { r } = resolver({
      'https://site.test/': {
        body: page('<link rel="alternate" type="application/rss+xml" href="/feed">'),
      },
      'https://site.test/feed': { body: RSS('Blog'), type: 'application/rss+xml' },
    });
    expect(await r.resolve('https://site.test')).toEqual({
      kind: 'feed',
      feed: { url: 'https://site.test/feed', title: 'Blog' },
    });
  });

  it('offers a choice when a page advertises several', async () => {
    const { r, asked } = resolver({
      'https://site.test/': {
        body: page(
          '<link rel="alternate" type="application/rss+xml" title="Posts" href="/posts.xml">' +
            '<link rel="alternate" type="application/atom+xml" title="Comments" href="/comments.xml">',
        ),
      },
    });
    expect(await r.resolve('https://site.test/')).toEqual({
      kind: 'choices',
      feeds: [
        { url: 'https://site.test/posts.xml', title: 'Posts' },
        { url: 'https://site.test/comments.xml', title: 'Comments' },
      ],
    });
    expect(asked).toEqual(['https://site.test/']);
  });

  it('tries the usual feed paths when nothing is advertised, and stops at the first', async () => {
    const { r, asked } = resolver({
      'https://site.test/about': { body: page('') },
      'https://site.test/feed.xml': { body: RSS('Found'), type: 'application/rss+xml' },
    });
    expect(await r.resolve('https://site.test/about')).toMatchObject({
      kind: 'feed',
      feed: { url: 'https://site.test/feed.xml' },
    });
    expect(asked).toEqual([
      'https://site.test/about',
      'https://site.test/feed',
      'https://site.test/rss.xml',
      'https://site.test/feed.xml',
    ]);
  });

  it('explains what went wrong in plain words', async () => {
    const { r } = resolver({ 'https://site.test/': { body: page('') } });
    expect(await r.resolve('https://site.test/')).toEqual({
      kind: 'error',
      message: 'We couldn’t find a feed at that address.',
    });
    expect(await r.resolve('https://nothing.test/')).toMatchObject({
      kind: 'error',
      message: /answered “404”/,
    });
  });

  it('refuses addresses that are not plain web addresses, without fetching them', async () => {
    expect(normalizeFeedInput(' example.com/blog#top ')).toEqual({
      ok: true,
      url: 'https://example.com/blog',
    });
    const { r, asked } = resolver({});
    for (const bad of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://x.test/',
      'https://u:p@x.test/',
      'http://',
    ]) {
      expect(normalizeFeedInput(bad).ok).toBe(false);
      expect(await r.resolve(bad)).toMatchObject({ kind: 'error' });
    }
    expect(asked).toEqual([]);
  });
});
