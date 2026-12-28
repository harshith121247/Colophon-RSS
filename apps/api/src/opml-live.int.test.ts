import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runImport } from '@colophon/core';
import { parseOpml } from '@colophon/feed-normalizer';
import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Resolver } from './feeds/resolve';
import { makeApp, startInfra, verifiedUser, type Infra, type TestApp } from './testing/app';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../fixtures/opml/${name}`, import.meta.url));
const ORIGIN = 'http://localhost:8080';

const resolver: Resolver = {
  resolve: (input) =>
    Promise.resolve({
      kind: 'feed',
      feed: { url: `${input.replace(/\/$/, '')}/feed.xml`, title: null },
    }),
};

describeIntegration('OPML and live updates', () => {
  let infra: Infra;
  let t: TestApp;

  beforeAll(async () => {
    infra = await startInfra();
    t = await makeApp(infra, { LIMIT_SIGNUP_PER_IP_PER_HOUR: '100' }, { feeds: { resolver } });
  }, 120_000);

  afterAll(async () => {
    await t.app.close();
    await infra.stop();
  });

  const upload = (app: TestApp, cookie: string, body: Buffer | string, type = 'text/x-opml') =>
    app.app.inject({
      method: 'POST',
      url: '/api/opml/import',
      headers: { cookie, origin: ORIGIN, 'content-type': type },
      payload: body,
    });

  const get = (cookie: string, url: string) =>
    t.app.inject({ method: 'GET', url, headers: { cookie, origin: ORIGIN } });

  const userIdOf = async (cookie: string) =>
    (await get(cookie, '/api/me')).json<{ id: string }>().id;

  describe('OPML', () => {
    it('imports a file, shows progress, exports it back, and undoes in one step', async () => {
      const { cookie } = await verifiedUser(t);
      const res = await upload(t, cookie, fixture('feedly.opml'));
      expect(res.statusCode).toBe(202);
      const job = res.json<{ id: string; status: string; total: number }>();
      expect(job).toMatchObject({ status: 'pending', total: 3 });
      expect((await get(cookie, '/api/opml/imports/latest')).json()).toMatchObject({
        import: { id: job.id },
      });

      // The import worker's part, run directly.
      await runImport(t.core, job.id, { resolve: (u) => Promise.resolve({ url: u }) });
      expect((await get(cookie, `/api/opml/imports/${job.id}`)).json()).toMatchObject({
        status: 'done',
        processed: 3,
        added: 3,
        report: [],
      });

      const subs = (await get(cookie, '/api/subscriptions')).json<{
        subscriptions: { feedUrl: string; folderId: string | null }[];
      }>();
      expect(subs.subscriptions.map((s) => s.feedUrl).sort()).toEqual([
        'https://engineering.example.com/feed.xml',
        'https://rust-weekly.example.org/rss',
        'https://type.example.net/atom.xml',
      ]);

      const exported = await get(cookie, '/api/opml/export');
      expect(exported.headers['content-type']).toBe('text/x-opml; charset=utf-8');
      expect(exported.headers['content-disposition']).toContain('attachment');
      const back = parseOpml(exported.body);
      if (!back.ok) throw new Error(back.message);
      expect(back.feeds.map((f) => [f.xmlUrl, f.folders]).sort()).toEqual([
        ['https://engineering.example.com/feed.xml', ['Tech']],
        ['https://rust-weekly.example.org/rss', ['Tech']],
        ['https://type.example.net/atom.xml', ['Design']],
      ]);

      const undone = await t.app.inject({
        method: 'POST',
        url: '/api/undo',
        headers: { cookie, origin: ORIGIN },
      });
      expect(undone.json()).toMatchObject({ undone: { label: 'Follow 3 feeds' } });
      expect((await get(cookie, '/api/subscriptions')).json()).toEqual({ subscriptions: [] });
      expect((await get(cookie, '/api/folders')).json()).toEqual({ folders: [] });
    });

    it('refuses files it cannot use, in plain words', async () => {
      const { cookie } = await verifiedUser(t);
      expect((await upload(t, cookie, '')).json()).toMatchObject({
        error: { message: 'Choose an OPML file to import.' },
      });
      expect((await upload(t, cookie, '<rss/>', 'application/xml')).json()).toMatchObject({
        error: { code: 'invalid', message: 'This file isn’t an OPML file.' },
      });
      expect((await upload(t, cookie, '<opml><body/></opml>')).json()).toMatchObject({
        error: { message: 'This file has no feeds in it.' },
      });
      expect((await upload(t, cookie, '{}', 'application/json')).statusCode).toBe(400);

      expect((await upload(t, cookie, fixture('inoreader.opml'))).statusCode).toBe(202);
      expect((await upload(t, cookie, fixture('inoreader.opml'))).json()).toMatchObject({
        error: { code: 'conflict' },
      });
    });

    it('enforces the size and length limits from config', async () => {
      const small = await makeApp(
        infra,
        { QUOTA_MAX_OPML_BYTES: '1024', QUOTA_MAX_OPML_ENTRIES: '2' },
        { feeds: { resolver } },
      );
      try {
        const { cookie } = await verifiedUser(small);
        const big = await upload(small, cookie, `<opml><body>${' '.repeat(2000)}</body></opml>`);
        expect(big.statusCode).toBe(413);
        expect(big.json()).toMatchObject({
          error: { code: 'too_large', message: 'That upload is too large.' },
        });
        const long = await upload(
          small,
          cookie,
          fixture('netnewswire.opml')
            .toString()
            .replace('</body>', '<outline xmlUrl="https://x.test/rss"/></body>'),
        );
        expect(long.statusCode).toBe(429);
        expect(long.json()).toMatchObject({
          error: {
            code: 'quota_exceeded',
            message: expect.stringMatching(/lists 3 feeds/) as string,
          },
        });
      } finally {
        await small.app.close();
      }
    });

    it('keeps each reader’s imports and exports to themselves', async () => {
      const a = await verifiedUser(t);
      const job = (await upload(t, a.cookie, fixture('podcasts.opml'))).json<{ id: string }>();
      const b = await verifiedUser(t);
      expect((await get(b.cookie, `/api/opml/imports/${job.id}`)).statusCode).toBe(404);
      expect((await get(b.cookie, '/api/opml/imports/latest')).json()).toEqual({ import: null });
      await runImport(t.core, job.id, { resolve: (u) => Promise.resolve({ url: u }) });
      const exported = parseOpml((await get(b.cookie, '/api/opml/export')).body);
      expect(exported.ok && exported.feeds).toEqual([]);
    });

    it('requires signing in', async () => {
      for (const url of ['/api/opml/export', '/api/opml/imports/latest', '/api/events/stream']) {
        expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      }
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/opml/import',
        headers: { origin: ORIGIN, 'content-type': 'text/x-opml' },
        payload: '<opml/>',
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('live updates', () => {
    let base = '';
    beforeAll(async () => {
      await t.app.listen({ port: 0, host: '127.0.0.1' });
      base = `http://127.0.0.1:${String((t.app.server.address() as AddressInfo).port)}`;
    });

    /** Opens a stream and collects its events until closed. */
    function stream(cookie: string) {
      const events: { event: string; data: unknown }[] = [];
      let raw = '';
      let response: IncomingMessage | undefined;
      let ended = false;
      const req = httpRequest(
        `${base}/api/events/stream`,
        { headers: { cookie, accept: 'text/event-stream' } },
        (res) => {
          response = res;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            raw += chunk;
            let split = raw.indexOf('\n\n');
            while (split !== -1) {
              const block = raw.slice(0, split);
              raw = raw.slice(split + 2);
              const event = /^event: (.*)$/m.exec(block)?.[1];
              const data = /^data: (.*)$/m.exec(block)?.[1];
              if (event && data) events.push({ event, data: JSON.parse(data) as unknown });
              split = raw.indexOf('\n\n');
            }
          });
          res.on('end', () => {
            ended = true;
          });
        },
      );
      req.end();
      const until = async (check: () => boolean, what: string) => {
        for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
        if (!check())
          throw new Error(`timed out waiting for ${what}; got ${JSON.stringify(events)}`);
      };
      return {
        events,
        headers: () => response?.headers,
        ended: () => ended,
        waitFor: (event: string) => until(() => events.some((e) => e.event === event), event),
        waitForEnd: () => until(() => ended, 'the stream to close'),
        close: () => req.destroy(),
      };
    }

    const publish = (notice: unknown) => t.redis.publish(t.liveChannel, JSON.stringify(notice));

    it('tells each reader about their own feeds, actions and imports only', async () => {
      const a = await verifiedUser(t);
      const sub = await t.app.inject({
        method: 'POST',
        url: '/api/subscriptions',
        headers: { cookie: a.cookie, origin: ORIGIN },
        payload: { url: 'https://live.test/' },
      });
      const feedId = sub.json<{ subscription: { feedId: number } }>().subscription.feedId;
      const b = await verifiedUser(t);

      const sa = stream(a.cookie);
      const sb = stream(b.cookie);
      await Promise.all([sa.waitFor('ready'), sb.waitFor('ready')]);
      expect(sa.headers()).toMatchObject({
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      });

      await publish({ type: 'entries', feedIds: [feedId, 999_999_999] });
      await sa.waitFor('entries');
      expect(sa.events.find((e) => e.event === 'entries')?.data).toEqual({ feedIds: [feedId] });

      // An action in another tab.
      await t.app.inject({
        method: 'POST',
        url: '/api/folders',
        headers: { cookie: a.cookie, origin: ORIGIN },
        payload: { name: 'Live' },
      });
      await sa.waitFor('state');

      await publish({
        type: 'import',
        userId: await userIdOf(a.cookie),
        importId: '0190a8e2-7b3c-7d4e-8f00-123456789abc',
        status: 'running',
        total: 4,
        processed: 1,
      });
      await sa.waitFor('import');
      expect(sa.events.find((e) => e.event === 'import')?.data).toEqual({
        importId: '0190a8e2-7b3c-7d4e-8f00-123456789abc',
        status: 'running',
        total: 4,
        processed: 1,
      });

      // Garbage on the channel is dropped, not relayed or fatal.
      await t.redis.publish(t.liveChannel, 'not json');
      await publish({ type: 'entries', feedIds: ['x'] });
      await publish({ type: 'state', userId: await userIdOf(b.cookie) });
      await sb.waitFor('state');
      expect(sb.events.map((e) => e.event)).toEqual(['ready', 'state']);
      sa.close();
      sb.close();
    });

    it('closes the oldest stream when a reader opens too many', async () => {
      const limited = await makeApp(
        infra,
        { LIVE_MAX_CONNECTIONS_PER_USER: '1' },
        { feeds: { resolver } },
      );
      await limited.app.listen({ port: 0, host: '127.0.0.1' });
      const previous = base;
      base = `http://127.0.0.1:${String((limited.app.server.address() as AddressInfo).port)}`;
      try {
        const { cookie } = await verifiedUser(limited);
        const first = stream(cookie);
        await first.waitFor('ready');
        const second = stream(cookie);
        await second.waitFor('ready');
        await first.waitForEnd();
        expect(second.ended()).toBe(false);
        second.close();
      } finally {
        base = previous;
        await limited.app.close();
      }
    });
  });
});
