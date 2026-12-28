import { createImageSigner } from '@colophon/content';
import { buildUserAgent, createFetcher, type Fetcher } from '@colophon/fetcher';
import { allowFixtureServer } from '@colophon/fetcher/testing';
import {
  FIXTURE_JPEG,
  FIXTURE_PNG,
  describeIntegration,
  startFixtureServer,
  type FixtureServer,
} from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ErrorBody } from './http';
import { memoryImageCache } from './images/cache';
import { TEST_IMAGE_KEYS, makeApp, startInfra, type Infra } from './testing/app';

const signImage = createImageSigner(TEST_IMAGE_KEYS);
const userAgent = buildUserAgent('1.0', 'https://example.test/contact');

describeIntegration('image proxy', () => {
  let infra: Infra | undefined;
  let server: FixtureServer;
  let fixtureFetcher: Fetcher;

  beforeAll(async () => {
    [infra, server] = await Promise.all([startInfra(), startFixtureServer()]);
    fixtureFetcher = createFetcher({
      clock: { now: () => new Date(), nowMs: () => Date.now() },
      userAgent,
      addressPolicy: allowFixtureServer,
    });
  }, 120_000);

  afterAll(async () => {
    await server.close();
    await infra?.stop();
  });

  /** An app whose image fetcher reaches the fixture server, counting each fetch. */
  async function app(env: Record<string, string> = {}, fetcher: Fetcher = fixtureFetcher) {
    const counter = { calls: 0 };
    const counting: Fetcher = {
      fetch: (request) => {
        counter.calls += 1;
        return fetcher.fetch(request);
      },
    };
    const cache = memoryImageCache();
    const t = await makeApp(infra!, env, { images: { cache, fetcher: counting } });
    return { ...t, counter, cache };
  }

  const proxied = (path: string) => signImage(`${server.url}${path}`) ?? '';

  describe('serving', () => {
    it('serves a signed image with safe headers, then from the cache', async () => {
      const t = await app();
      const res = await t.app.inject({ method: 'GET', url: proxied('/images/photo.jpg') });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(FIXTURE_JPEG)).toBe(true);
      expect(res.headers).toMatchObject({
        'content-type': 'image/jpeg',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'public, max-age=2592000, immutable',
      });
      await t.app.inject({ method: 'GET', url: proxied('/images/photo.jpg') });
      expect(t.counter.calls).toBe(1);
      await t.app.close();
    });

    it('trusts the bytes, not the remote content type', async () => {
      const t = await app();
      const res = await t.app.inject({ method: 'GET', url: proxied('/images/photo.png') });
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.rawPayload.equals(FIXTURE_PNG)).toBe(true);
      await t.app.close();
    });

    it('100 readers opening one image cause a single fetch', async () => {
      const t = await app();
      const url = proxied('/images/photo.jpg');
      const responses = await Promise.all(
        Array.from({ length: 100 }, () => t.app.inject({ method: 'GET', url })),
      );
      expect(responses.every((r) => r.statusCode === 200)).toBe(true);
      expect(t.counter.calls).toBe(1);
      await t.app.close();
    });

    it('fetches again once the cached copy is older than IMAGE_CACHE_DAYS', async () => {
      const t = await app();
      const url = proxied('/images/photo.jpg');
      await t.app.inject({ method: 'GET', url });
      t.clock.advance(31 * 86_400_000);
      await t.app.inject({ method: 'GET', url });
      expect(t.counter.calls).toBe(2);
      await t.app.close();
    });
  });

  it('every other API response gets a restrictive policy', async () => {
    const t = await app();
    const res = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers).toMatchObject({
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    await t.app.close();
  });

  describe('refusals (negative tests)', () => {
    async function expectNotAvailable(t: Awaited<ReturnType<typeof app>>, url: string) {
      const res = await t.app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      const body = res.json<ErrorBody>();
      expect(body.error.code).toBe('not_found');
      expect(body.error.requestId).toBe(res.headers['x-request-id']);
      expect(res.headers['content-type']).toContain('application/json');
    }

    it('refuses unsigned, tampered, and retired-key URLs without fetching', async () => {
      const t = await app();
      const good = proxied('/images/photo.jpg');
      const [, , , keyId = '', sig = '', encoded = ''] = good.split('/');
      const evil = Buffer.from(`${server.url}/images/drawing.svg`).toString('base64url');
      await expectNotAvailable(t, `/api/img/${keyId}/${sig}/${evil}`);
      await expectNotAvailable(t, `/api/img/old/${sig}/${encoded}`);
      await expectNotAvailable(t, `/api/img/${keyId}/${'A'.repeat(43)}/${encoded}`);
      expect(t.counter.calls).toBe(0);
      await t.app.close();
    });

    it('refuses SVG and HTML posing as an image, and remembers the failure', async () => {
      const t = await app();
      await expectNotAvailable(t, proxied('/images/drawing.svg'));
      await expectNotAvailable(t, proxied('/images/fake.jpg'));
      await expectNotAvailable(t, proxied('/images/fake.jpg'));
      expect(t.counter.calls).toBe(2);
      expect(t.cache.size()).toBe(0);
      await t.app.close();
    });

    it('refuses images over IMAGE_PROXY_MAX_BYTES', async () => {
      const t = await app({ IMAGE_PROXY_MAX_BYTES: '2048' });
      await expectNotAvailable(t, proxied('/images/big.jpg?bytes=5000'));
      expect(
        (await t.app.inject({ method: 'GET', url: proxied('/images/big.jpg?bytes=1500') }))
          .statusCode,
      ).toBe(200);
      await t.app.close();
    });

    it('never fetches private addresses, directly or by redirect', async () => {
      // The production address policy: loopback (the fixture server) and metadata IPs are refused.
      const guarded = createFetcher({
        clock: { now: () => new Date(), nowMs: () => Date.now() },
        userAgent,
      });
      const t = await app({}, guarded);
      await expectNotAvailable(t, proxied('/images/photo.jpg'));
      await expectNotAvailable(t, signImage('http://169.254.169.254/latest/meta-data/') ?? '');
      await t.app.close();
    });

    it('applies its own per-IP rate limit', async () => {
      const t = await app({ LIMIT_IMAGES_PER_IP_PER_MINUTE: '3' });
      const url = proxied('/images/photo.jpg');
      const codes = [];
      for (let i = 0; i < 4; i++)
        codes.push((await t.app.inject({ method: 'GET', url })).statusCode);
      expect(codes).toEqual([200, 200, 200, 429]);
      await t.app.close();
    });
  });
});
