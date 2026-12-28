import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BASIC_FEED_ETAG,
  BASIC_FEED_LAST_MODIFIED,
  startFixtureServer,
  type FixtureServer,
} from './fixture-server';

let server: FixtureServer;

beforeAll(async () => {
  server = await startFixtureServer();
});

afterAll(async () => {
  await server.close();
});

describe('fixture server', () => {
  it('serves the basic feed with caching validators', async () => {
    const res = await fetch(`${server.url}/feeds/basic.xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe(BASIC_FEED_ETAG);
    expect(res.headers.get('last-modified')).toBe(BASIC_FEED_LAST_MODIFIED);
    expect(await res.text()).toContain('<rss version="2.0">');
  });

  it('answers 304 to a matching If-None-Match', async () => {
    const res = await fetch(`${server.url}/feeds/basic.xml`, {
      headers: { 'if-none-match': BASIC_FEED_ETAG },
    });
    expect(res.status).toBe(304);
  });

  it('answers 304 to a matching If-Modified-Since', async () => {
    const res = await fetch(`${server.url}/feeds/basic.xml`, {
      headers: { 'if-modified-since': BASIC_FEED_LAST_MODIFIED },
    });
    expect(res.status).toBe(304);
  });

  it.each([301, 302, 307, 308])('issues a %i redirect', async (code) => {
    const res = await fetch(`${server.url}/redirect/${String(code)}`, { redirect: 'manual' });
    expect(res.status).toBe(code);
    expect(res.headers.get('location')).toBe('/feeds/basic.xml');
  });

  it('returns arbitrary status codes', async () => {
    expect((await fetch(`${server.url}/status/503`)).status).toBe(503);
    expect((await fetch(`${server.url}/status/410`)).status).toBe(410);
  });

  it('404s unknown routes', async () => {
    expect((await fetch(`${server.url}/nope`)).status).toBe(404);
  });
});
