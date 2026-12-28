import { createHash } from 'node:crypto';
import {
  BASIC_FEED_ETAG,
  BASIC_FEED_LAST_MODIFIED,
  BASIC_FEED_XML,
  FakeClock,
  startFixtureServer,
  type FixtureServer,
} from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFetcher, type FetchResult, type FetcherOptions } from './fetcher';
import { buildUserAgent } from './headers';
import { allowFixtureServer, fakeResolver } from './testing';

let server: FixtureServer;
let port: string;
const clock = new FakeClock(Date.UTC(2026, 0, 1, 12, 0, 0));
const userAgent = buildUserAgent('1.0', 'https://example.test/contact');
const BASIC_HASH = createHash('sha256').update(BASIC_FEED_XML).digest('hex');

beforeAll(async () => {
  server = await startFixtureServer();
  port = new URL(server.url).port;
});

afterAll(async () => {
  await server.close();
});

/** A fetcher allowed to reach only the local fixture server. */
function testFetcher(overrides: Partial<FetcherOptions> = {}) {
  return createFetcher({
    clock,
    userAgent,
    addressPolicy: allowFixtureServer,
    resolver: fakeResolver({ 'feeds.test': ['127.0.0.1'] }),
    ...overrides,
  });
}

function expectKind<K extends FetchResult['kind']>(result: FetchResult, kind: K) {
  if (result.kind !== kind) {
    throw new Error(`expected ${kind}, got ${JSON.stringify({ ...result, body: undefined })}`);
  }
  return result as Extract<FetchResult, { kind: K }>;
}

const at = (path: string) => `${server.url}${path}`;

describe('successful fetches', () => {
  it('returns the body, its hash, validators, and content type', async () => {
    const result = expectKind(await testFetcher().fetch({ url: at('/feeds/basic.xml') }), 'ok');
    expect(result.body.toString()).toBe(BASIC_FEED_XML);
    expect(result.bodyHash).toBe(BASIC_HASH);
    expect(result.etag).toBe(BASIC_FEED_ETAG);
    expect(result.lastModified).toBe(BASIC_FEED_LAST_MODIFIED);
    expect(result.contentType).toContain('rss');
    expect(result.redirects).toEqual([]);
  });

  it('resolves host names through the resolver', async () => {
    const result = await testFetcher().fetch({ url: `http://feeds.test:${port}/feeds/basic.xml` });
    expect(expectKind(result, 'ok').finalUrl).toBe(`http://feeds.test:${port}/feeds/basic.xml`);
  });

  it.each(['gzip', 'deflate', 'br'])('decompresses %s', async (encoding) => {
    const result = expectKind(await testFetcher().fetch({ url: at(`/encoded/${encoding}`) }), 'ok');
    expect(result.body.toString()).toBe(BASIC_FEED_XML);
  });

  it('reports the server freshness hint', async () => {
    const result = expectKind(await testFetcher().fetch({ url: at('/cache?max-age=900') }), 'ok');
    expect(result.hints.cacheMaxAgeMs).toBe(900_000);
  });
});

describe('conditional GET', () => {
  it('sends ETag and gets a 304', async () => {
    const result = await testFetcher().fetch({
      url: at('/feeds/basic.xml'),
      etag: BASIC_FEED_ETAG,
    });
    expect(expectKind(result, 'not_modified').reason).toBe('http_304');
  });

  it('sends Last-Modified and gets a 304', async () => {
    const result = await testFetcher().fetch({
      url: at('/feeds/basic.xml'),
      lastModified: BASIC_FEED_LAST_MODIFIED,
    });
    expect(expectKind(result, 'not_modified').reason).toBe('http_304');
  });

  it('falls back to the body hash when the server has no validators', async () => {
    const fetcher = testFetcher();
    expectKind(await fetcher.fetch({ url: at('/no-validators') }), 'ok');
    const again = await fetcher.fetch({ url: at('/no-validators'), previousBodyHash: BASIC_HASH });
    expect(expectKind(again, 'not_modified').reason).toBe('same_body');
  });
});

describe('redirects', () => {
  it.each([301, 302, 307, 308])('follows %i and reports the hop', async (code) => {
    const result = expectKind(
      await testFetcher().fetch({ url: at(`/redirect/${String(code)}`) }),
      'ok',
    );
    expect(result.finalUrl).toBe(at('/feeds/basic.xml'));
    expect(result.redirects).toEqual([
      { from: at(`/redirect/${String(code)}`), to: at('/feeds/basic.xml'), status: code },
    ]);
  });

  it('does not send validators to a redirect target', async () => {
    // With the validator, basic.xml would answer 304; across a redirect we must get the body.
    const result = await testFetcher().fetch({ url: at('/redirect/301'), etag: BASIC_FEED_ETAG });
    expectKind(result, 'ok');
  });

  it('stops redirect loops and over-long chains', async () => {
    const loop = expectKind(await testFetcher().fetch({ url: at('/loop') }), 'error');
    expect(loop.errorClass).toBe('invalid_url');

    const chain = encodeURIComponent(`/redirect/301?to=${encodeURIComponent('/feeds/basic.xml')}`);
    const twoHops = at(`/redirect/301?to=${chain}`);
    const limited = await testFetcher({ limits: { maxRedirects: 1 } }).fetch({ url: twoHops });
    expect(expectKind(limited, 'error').message).toMatch(/too many redirects/i);
  });
});

describe('HTTP errors', () => {
  it.each([
    [404, 'http_4xx'],
    [410, 'http_4xx'],
    [500, 'http_5xx'],
    [503, 'http_5xx'],
    [429, 'rate_limited'],
  ] as const)('classifies %i as %s', async (code, errorClass) => {
    const result = expectKind(
      await testFetcher().fetch({ url: at(`/status/${String(code)}`) }),
      'error',
    );
    expect(result.errorClass).toBe(errorClass);
    expect(result.status).toBe(code);
  });

  it('passes Retry-After through on 429 and 503', async () => {
    const limited = expectKind(
      await testFetcher().fetch({ url: at('/status/429?retry-after=120') }),
      'error',
    );
    expect(limited.hints.retryAfterMs).toBe(120_000);
    const unavailable = expectKind(
      await testFetcher().fetch({
        url: at(`/status/503?retry-after=${encodeURIComponent('Thu, 01 Jan 2026 12:10:00 GMT')}`),
      }),
      'error',
    );
    expect(unavailable.hints.retryAfterMs).toBe(600_000);
  });
});

describe('limits', () => {
  it('refuses bodies over the cap, declared or not', async () => {
    const fetcher = testFetcher({ limits: { maxBodyBytes: 10_000 } });
    const big = expectKind(await fetcher.fetch({ url: at('/large?bytes=20000') }), 'error');
    expect(big.errorClass).toBe('too_large');
    expectKind(await fetcher.fetch({ url: at('/large?bytes=9000') }), 'ok');
  });

  it('a request may lower the body cap, never raise it', async () => {
    const fetcher = testFetcher({ limits: { maxBodyBytes: 10_000 } });
    const lowered = await fetcher.fetch({ url: at('/large?bytes=5000'), maxBodyBytes: 1000 });
    expect(expectKind(lowered, 'error').errorClass).toBe('too_large');
    const raised = await fetcher.fetch({ url: at('/large?bytes=20000'), maxBodyBytes: 1_000_000 });
    expect(expectKind(raised, 'error').errorClass).toBe('too_large');
  });

  it('sends the requested Accept header, defaulting to feed types', async () => {
    const fetcher = testFetcher();
    const page = expectKind(
      await fetcher.fetch({ url: at('/echo/accept'), accept: 'text/html' }),
      'ok',
    );
    expect(page.body.toString()).toBe('text/html');
    const feed = expectKind(await fetcher.fetch({ url: at('/echo/accept') }), 'ok');
    expect(feed.body.toString()).toContain('application/rss+xml');
  });

  it('stops a decompression bomb at the cap instead of inflating it', async () => {
    const fetcher = testFetcher({ limits: { maxBodyBytes: 1024 * 1024 } });
    // Warm up: the fixture server builds the bomb in this same process.
    await fetcher.fetch({ url: at('/bomb?mb=50') });
    const before = process.memoryUsage().arrayBuffers;
    const bomb = await fetcher.fetch({ url: at('/bomb?mb=50') });
    expect(expectKind(bomb, 'error').errorClass).toBe('too_large');
    // 50 MB inflated would show up here; stopping at the 1 MB cap does not.
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(20 * 1024 * 1024);
  });

  it('classifies broken compression as a parse error', async () => {
    const result = expectKind(await testFetcher().fetch({ url: at('/bad-encoding') }), 'error');
    expect(result.errorClass).toBe('parse');
  });

  it('times out slow headers and stalled bodies', async () => {
    const fetcher = testFetcher({ limits: { readTimeoutMs: 150 } });
    const headers = expectKind(await fetcher.fetch({ url: at('/slow/headers?ms=2000') }), 'error');
    expect(headers.errorClass, headers.message).toBe('timeout');
    const body = expectKind(await fetcher.fetch({ url: at('/slow/body?ms=2000') }), 'error');
    expect(body.errorClass, body.message).toBe('timeout');
  });

  it('enforces the total deadline even when bytes keep trickling', async () => {
    const fetcher = testFetcher({ limits: { readTimeoutMs: 5_000, totalTimeoutMs: 200 } });
    const result = expectKind(await fetcher.fetch({ url: at('/slow/headers?ms=2000') }), 'error');
    expect(result.errorClass).toBe('timeout');
    expect(result.durationMs).toBeLessThan(1500);
  });

  it('treats a connection dropped mid-body as a network error', async () => {
    const result = expectKind(await testFetcher().fetch({ url: at('/truncated') }), 'error');
    expect(['network', 'parse']).toContain(result.errorClass);
  });

  it('identifies itself with an honest User-Agent', () => {
    // The fixture echoes nothing, so check the function the fetcher calls.
    expect(userAgent(3)).toBe('Colophon/1.0 (+https://example.test/contact; 3 subscribers)');
  });
});

describe('SSRF guard (negative tests)', () => {
  it('blocks the fixture server itself under the production policy', async () => {
    const strict = createFetcher({ clock, userAgent });
    const result = expectKind(await strict.fetch({ url: at('/feeds/basic.xml') }), 'error');
    expect(result.errorClass).toBe('blocked_ssrf');
  });

  it.each(['http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://localhost/'])(
    'blocks loopback spelled as %s under the production policy',
    async (url) => {
      const strict = createFetcher({
        clock,
        userAgent,
        resolver: fakeResolver({ localhost: ['127.0.0.1', '::1'] }),
      });
      expect(expectKind(await strict.fetch({ url }), 'error').errorClass).toBe('blocked_ssrf');
    },
  );

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://127.0.0.2/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://2852039166/', // decimal spelling of 169.254.169.254
    'http://0xa9.0xfe.0xa9.0xfe/', // hex spelling
    'http://0251.0376.0251.0376/', // octal spelling
    'http://0x7f.2/', // 127.0.0.2 in mixed notation
    'http://0/',
  ])('blocks %s before connecting', async (url) => {
    const result = expectKind(await testFetcher().fetch({ url }), 'error');
    expect(result.errorClass).toBe('blocked_ssrf');
  });

  it('blocks a redirect to cloud metadata', async () => {
    const to = encodeURIComponent('http://169.254.169.254/latest/meta-data/');
    const result = expectKind(
      await testFetcher().fetch({ url: at(`/redirect/302?to=${to}`) }),
      'error',
    );
    expect(result.errorClass).toBe('blocked_ssrf');
    expect(result.redirects).toHaveLength(1);
  });

  it('blocks a redirect to a host name that resolves internally', async () => {
    const resolver = fakeResolver({ 'evil.test': ['10.1.2.3'] });
    const to = encodeURIComponent('http://evil.test/');
    const result = await testFetcher({ resolver }).fetch({ url: at(`/redirect/301?to=${to}`) });
    expect(expectKind(result, 'error').errorClass).toBe('blocked_ssrf');
  });

  it('blocks a host whose answer mixes public and internal addresses', async () => {
    const resolver = fakeResolver({ 'mixed.test': ['93.184.216.34', '127.0.0.2'] });
    const result = await testFetcher({ resolver }).fetch({ url: 'http://mixed.test/' });
    expect(expectKind(result, 'error').errorClass).toBe('blocked_ssrf');
  });

  it('connects to the address it checked, so a changed DNS answer is never used', async () => {
    // First answer passes the check; any later lookup would point inside the network.
    let lookups = 0;
    const resolver = fakeResolver({
      'rebind.test': () => (lookups++ === 0 ? ['127.0.0.1'] : ['10.0.0.1']),
    });
    const result = await testFetcher({ resolver }).fetch({
      url: `http://rebind.test:${port}/feeds/basic.xml`,
    });
    expectKind(result, 'ok');
    expect(lookups).toBe(1);
  });

  it.each([
    ['file:///etc/passwd', 'invalid_url'],
    ['gopher://example.test/', 'invalid_url'],
    ['http://user:pass@example.test/', 'invalid_url'],
    ['not a url', 'invalid_url'],
  ] as const)('refuses %s', async (url, errorClass) => {
    expect(expectKind(await testFetcher().fetch({ url }), 'error').errorClass).toBe(errorClass);
  });

  it('classifies an unknown host as a DNS error', async () => {
    const result = await testFetcher().fetch({ url: 'http://nowhere.test/' });
    expect(expectKind(result, 'error').errorClass).toBe('dns');
  });
});
