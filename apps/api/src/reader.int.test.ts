import { createImageSigner } from '@colophon/content';
import { subscribe } from '@colophon/core';
import { entryEnclosures, entryUserState } from '@colophon/db';
import { factories } from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Resolution, Resolver } from './feeds/resolve';
import {
  TEST_IMAGE_KEYS,
  makeApp,
  startInfra,
  verifiedUser,
  type Infra,
  type TestApp,
} from './testing/app';

/** Resolves test addresses without any network: `https://<name>.test/` → its feed. */
const fakeResolver: Resolver = {
  resolve(input) {
    if (input.includes('several')) {
      return Promise.resolve<Resolution>({
        kind: 'choices',
        feeds: [
          { url: 'https://several.test/posts.xml', title: 'Posts' },
          { url: 'https://several.test/comments.xml', title: 'Comments' },
        ],
      });
    }
    const host = new URL(input.startsWith('http') ? input : `https://${input}`).host;
    return Promise.resolve({
      kind: 'feed',
      feed: { url: `https://${host}/feed.xml`, title: host },
    });
  },
};

describeIntegration('reader API', () => {
  let infra: Infra;
  let t: TestApp;

  beforeAll(async () => {
    infra = await startInfra();
    t = await makeApp(
      infra,
      { LIMIT_SIGNUP_PER_IP_PER_HOUR: '50' },
      { feeds: { resolver: fakeResolver } },
    );
  }, 120_000);

  afterAll(async () => {
    await t.app.close();
    await infra.stop();
  });

  function as(cookie: string) {
    const call = async (
      method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
      url: string,
      payload?: unknown,
    ) => {
      const res = await t.app.inject({
        method,
        url,
        headers: { cookie, origin: 'http://localhost:8080' },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      return {
        status: res.statusCode,
        body: res.body ? res.json<Record<string, unknown>>() : {},
      };
    };
    return call;
  }

  /** A signed-in reader following one new feed that has `n` cleaned entries. */
  async function readerWithFeed(n = 3) {
    const { cookie } = await verifiedUser(t);
    const call = as(cookie);
    const host = `site-${String(Math.random()).slice(2, 10)}.test`;
    const res = await call('POST', '/api/subscriptions', { url: host });
    expect(res.status).toBe(201);
    const subscription = res.body.subscription as { id: string; feedId: number };
    const entries = await factories(t.core).entries(subscription.feedId, n);
    return { call, subscription, entryIds: entries.map((e) => e.id) };
  }

  it('gives lists a picture, a plain preview and the website’s icon, all from our own address', async () => {
    const { call, subscription } = await readerWithFeed(0);
    const picture = `/api/img/k1/${'a'.repeat(43)}/aHR0cHM`;
    const [entry] = await factories(t.core).entries(subscription.feedId, 1, () => ({
      contentHtml: `<p>Salt &amp; pepper</p><img alt="" src="${picture}"><img src="/api/img/x/y/z">`,
      removalReport: {
        elementsRemoved: 0,
        trackersRemoved: 2,
        linksDecloaked: 0,
        paramsStripped: 1,
        embedsBlocked: 0,
      },
    }));
    // Long enough that the preview's source ends in the middle of a tag.
    const [bare] = await factories(t.core).entries(subscription.feedId, 1, () => ({
      contentHtml: `<p>Short.</p>${'<p> </p>'.repeat(495)}<a href="https://x.test/${'y'.repeat(200)}">z</a>`,
    }));
    const { body } = await call('GET', '/api/entries');
    expect(body.items).toMatchObject([
      { id: bare?.id, image: null, excerpt: 'Short.' },
      { id: entry?.id, image: picture, excerpt: 'Salt & pepper' },
    ]);
    // A photo in the summary counts, and so does one the feed attached beside the text.
    const [summed, attached] = await factories(t.core).entries(subscription.feedId, 2, (i) =>
      i === 0 ? { summaryHtml: `<img src="${picture}">Hi` } : {},
    );
    await t.core.db.insert(entryEnclosures).values({
      entryId: attached!.id,
      url: 'https://a.test/photo.jpg',
      mimeType: 'image/jpeg',
    });
    const photo = createImageSigner(TEST_IMAGE_KEYS)('https://a.test/photo.jpg');
    expect((await call('GET', '/api/entries?limit=2')).body.items).toMatchObject([
      { id: attached?.id, image: photo },
      { id: summed?.id, image: picture },
    ]);
    expect((await call('GET', `/api/entries/${String(attached?.id)}`)).body.image).toBe(photo);
    // Pictures are pictures, not attachments to listen to.
    expect((await call('GET', '/api/entries?q=has:enclosure')).body.items).toEqual([]);
    expect((await call('GET', '/api/entries?q=has:image')).body.items).toHaveLength(3);

    const detail = await call('GET', `/api/entries/${String(entry?.id)}`);
    expect(detail.body.removalReport).toMatchObject({ trackersRemoved: 2, paramsStripped: 1 });

    const icons = async () =>
      (
        (await call('GET', '/api/subscriptions')).body.subscriptions as { icon: string | null }[]
      ).map((x) => x.icon);
    expect(await icons()).toEqual([null]);
    await factories(t.core).feed({
      url: 'https://with-icon.test/feed.xml',
      title: 'With an icon',
      iconUrl: 'https://with-icon.test/wide-logo.png',
      siteIconUrl: 'https://with-icon.test/icon.png',
    });
    await call('POST', '/api/subscriptions', { url: 'with-icon.test' });
    const signed = createImageSigner(TEST_IMAGE_KEYS)('https://with-icon.test/icon.png');
    expect(await icons()).toContain(signed);
  });

  it('lets a reader do everything from the API alone', async () => {
    const { call, subscription, entryIds } = await readerWithFeed(4);
    const [e1, e2, e3, e4] = entryIds as [number, number, number, number];

    // Several feeds at one address: the reader is asked to pick, nothing is followed yet.
    const choose = await call('POST', '/api/subscriptions', { url: 'https://several.test/' });
    expect(choose).toMatchObject({ status: 200, body: { kind: 'choices' } });
    expect((await call('GET', '/api/subscriptions')).body.subscriptions).toHaveLength(1);

    // The list, newest first, all unread.
    const list = await call('GET', '/api/entries?view=all&state=unread');
    expect((list.body.items as { id: number }[]).map((i) => i.id)).toEqual([e4, e3, e2, e1]);
    expect((await call('GET', '/api/counts')).body).toMatchObject({
      total: 4,
      subscriptions: { [subscription.id]: 4 },
    });

    // Paging.
    const page1 = await call('GET', '/api/entries?limit=2');
    const page2 = await call('GET', `/api/entries?limit=2&after=${String(page1.body.nextCursor)}`);
    expect(
      [...(page1.body.items as { id: number }[]), ...(page2.body.items as { id: number }[])].map(
        (i) => i.id,
      ),
    ).toEqual([e4, e3, e2, e1]);

    // Open an article; read, star.
    const article = await call('GET', `/api/entries/${String(e4)}`);
    expect(article.body).toMatchObject({ id: e4, read: false, tags: [] });
    expect(article.body).not.toHaveProperty('sourceContentHtml');
    expect(await call('POST', '/api/entries/state', { ids: [e4], action: 'read' })).toMatchObject({
      body: { changed: 1 },
    });
    await call('POST', '/api/entries/state', { ids: [e3], action: 'star' });
    expect((await call('GET', '/api/entries?view=starred')).body.items).toHaveLength(1);

    // Undo the star, then see the read is next in line.
    expect((await call('GET', '/api/undo')).body).toMatchObject({
      next: { label: 'Star an article' },
    });
    const undone = await call('POST', '/api/undo');
    expect(undone.body).toMatchObject({
      undone: { label: 'Star an article' },
      next: { label: 'Mark an article as read' },
    });
    expect((await call('GET', '/api/entries?view=starred')).body.items).toHaveLength(0);

    // Folders and tags.
    const folder = await call('POST', '/api/folders', { name: 'Reading' });
    expect(folder.status).toBe(201);
    const folderId = folder.body.id as string;
    expect(
      (await call('PATCH', `/api/subscriptions/${subscription.id}`, { folderId, title: 'Mine' }))
        .body,
    ).toMatchObject({
      folderId,
      title: 'Mine',
    });
    const tag = await call('POST', '/api/tags', { name: 'Later' });
    await call('PUT', `/api/entries/${String(e2)}/tags`, { tagIds: [tag.body.id] });
    expect(
      (await call('GET', `/api/entries?view=tag:${String(tag.body.id)}`)).body.items,
    ).toHaveLength(1);
    expect((await call('GET', '/api/tags')).body.tags).toEqual([
      { id: tag.body.id, name: 'Later', entryCount: 1 },
    ]);

    // Mark the folder read up to what was loaded: a newer entry stays unread.
    const late = await factories(t.core).entries(subscription.feedId, 1);
    const marked = await call('POST', '/api/mark-read', { view: `folder:${folderId}`, upTo: e4 });
    expect(marked.body).toEqual({ changed: 3 });
    const unread = await call('GET', `/api/entries?view=folder:${folderId}&state=unread`);
    expect((unread.body.items as { id: number }[]).map((i) => i.id)).toEqual([late[0]?.id]);

    // Markers move forward only.
    await call('PUT', `/api/markers/folder:${folderId}`, { entryId: e3 });
    await call('PUT', `/api/markers/folder:${folderId}`, { entryId: e1 });
    expect((await call('GET', '/api/markers')).body).toEqual({
      markers: { [`folder:${folderId}`]: e3 },
    });

    // Unfollow, then undo it.
    expect((await call('DELETE', `/api/subscriptions/${subscription.id}`)).status).toBe(204);
    expect((await call('GET', '/api/subscriptions')).body.subscriptions).toHaveLength(0);
    await call('POST', '/api/undo');
    expect((await call('GET', '/api/subscriptions')).body.subscriptions).toHaveLength(1);
  });

  it('never shows or changes another reader’s things', async () => {
    const a = await readerWithFeed(2);
    const folder = (await a.call('POST', '/api/folders', { name: 'A' })).body.id as string;
    const tag = (await a.call('POST', '/api/tags', { name: 'A' })).body.id as string;
    const { cookie } = await verifiedUser(t);
    const b = as(cookie);
    const entry = a.entryIds[0] ?? 0;

    const notFound = [
      await b('PATCH', `/api/subscriptions/${a.subscription.id}`, { title: 'x' }),
      await b('DELETE', `/api/subscriptions/${a.subscription.id}`),
      await b('POST', `/api/subscriptions/${a.subscription.id}/retry`),
      await b('PATCH', `/api/folders/${folder}`, { name: 'x' }),
      await b('DELETE', `/api/folders/${folder}`),
      await b('PATCH', `/api/tags/${tag}`, { name: 'x' }),
      await b('DELETE', `/api/tags/${tag}`),
      await b('GET', `/api/entries/${String(entry)}`),
      await b('PUT', `/api/entries/${String(entry)}/tags`, { tagIds: [] }),
    ];
    expect(notFound.map((r) => r.status)).toEqual(notFound.map(() => 404));

    // Lists, counts and bulk actions simply see nothing of A's.
    expect(
      (await b('GET', `/api/entries?view=subscription:${a.subscription.id}`)).body.items,
    ).toEqual([]);
    expect((await b('GET', `/api/entries?view=folder:${folder}`)).body.items).toEqual([]);
    expect((await b('GET', '/api/counts')).body).toMatchObject({ total: 0, subscriptions: {} });
    expect(
      (
        await b('POST', '/api/mark-read', {
          view: `subscription:${a.subscription.id}`,
          upTo: entry,
        })
      ).status,
    ).toBe(404);
    expect(
      (await b('POST', '/api/mark-read', { view: `folder:${folder}`, upTo: entry })).body,
    ).toEqual({ changed: 0 });
    expect((await b('POST', '/api/entries/state', { ids: [entry], action: 'star' })).status).toBe(
      404,
    );
    expect((await b('POST', '/api/undo')).body).toEqual({ undone: null, next: null });

    // A's things are untouched.
    expect((await a.call('GET', '/api/counts')).body).toMatchObject({ total: 2, starred: 0 });
  });

  it('brings saved articles back, and lists how much each feed is read', async () => {
    const { cookie } = await verifiedUser(t);
    const call = as(cookie);
    const f = factories(t.core);
    const feed = await f.feed();
    const [post] = await f.entries(feed.id, 1);
    const id = post!.id;
    const me = (await call('GET', '/api/me')).body as { id: string };
    const sub = await subscribe(t.core, me.id, { feedId: feed.id });
    const act = (action: string) => call('POST', '/api/entries/state', { ids: [id], action });
    const due = async () => (await call('GET', '/api/entries?view=due')).body.items as unknown[];

    await act('save');
    expect(await due()).toEqual([]);
    expect((await act('keep')).body).toEqual({ changed: 0 });
    // This reader's is the only saved article in this database just now.
    await t.core.db
      .update(entryUserState)
      .set({ resurfaceAt: new Date(t.core.clock.nowMs() - 1000) });
    expect(await due()).toMatchObject([{ id, saved: true, timesBack: 0 }]);
    expect((await call('GET', '/api/counts')).body).toMatchObject({ saved: 1, due: 1 });
    expect((await act('open')).body).toEqual({ changed: 2 });
    expect(await due()).toEqual([]);

    const tidy = await call('GET', '/api/tidy');
    expect(tidy.body).toMatchObject({
      countedAt: null,
      feeds: [{ subscriptionId: sub.id, received: 0, opened: 0, reason: null }],
    });
    expect((await call('POST', '/api/tidy/keep', { id: sub.id })).body).toEqual({ changed: 1 });
    expect((await call('GET', '/api/undo')).body).toMatchObject({ next: { label: 'Keep a feed' } });
    const other = as((await verifiedUser(t)).cookie);
    expect((await other('POST', '/api/tidy/keep', { id: sub.id })).status).toBe(404);
    expect((await other('GET', '/api/tidy')).body).toMatchObject({ feeds: [] });
    expect((await other('GET', '/api/entries?view=due')).body.items).toEqual([]);
  });

  it('requires signing in for every reader route', async () => {
    const id = '0190a8e2-7b3c-7d4e-8f00-123456789abc';
    const routes: ['GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', string][] = [
      ['GET', '/api/catalog'],
      ['GET', '/api/catalog/writing-about?q=tea'],
      ['GET', '/api/explore'],
      ['GET', '/api/tidy'],
      ['POST', '/api/tidy/keep'],
      ['POST', '/api/catalog/follow'],
      ['GET', '/api/subscriptions'],
      ['POST', '/api/subscriptions'],
      ['POST', '/api/subscriptions/discover'],
      ['PATCH', `/api/subscriptions/${id}`],
      ['DELETE', `/api/subscriptions/${id}`],
      ['POST', `/api/subscriptions/${id}/retry`],
      ['GET', '/api/folders'],
      ['POST', '/api/folders'],
      ['GET', '/api/tags'],
      ['POST', '/api/tags'],
      ['GET', '/api/entries'],
      ['GET', '/api/entries/1'],
      ['PUT', '/api/entries/1/tags'],
      ['POST', '/api/entries/state'],
      ['POST', '/api/mark-read'],
      ['GET', '/api/counts'],
      ['GET', '/api/undo'],
      ['POST', '/api/undo'],
      ['GET', '/api/markers'],
      ['PUT', '/api/markers/all'],
    ];
    for (const [method, url] of routes) {
      const res = await t.app.inject({
        method,
        url,
        headers: { origin: 'http://localhost:8080' },
        payload: {},
      });
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
  });

  it('rejects bad input with readable messages', async () => {
    const { cookie } = await verifiedUser(t);
    const call = as(cookie);
    expect(await call('GET', '/api/entries?view=everything')).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid' } },
    });
    expect((await call('GET', '/api/entries?limit=500')).status).toBe(400);
    expect(
      (await call('GET', `/api/entries?view=smart:0190a8e2-7b3c-7d4e-8f00-123456789abc`)).body,
    ).toMatchObject({
      error: { code: 'not_found', message: 'Smart folder not found.' },
    });
    expect((await call('POST', '/api/entries/state', { ids: [], action: 'read' })).status).toBe(
      400,
    );
    expect(
      (await call('PATCH', '/api/subscriptions/0190a8e2-7b3c-7d4e-8f00-123456789abc', {})).status,
    ).toBe(400);
    expect((await call('PUT', '/api/markers/nope', { entryId: 1 })).status).toBe(400);
  });

  describe('feed lookups', () => {
    it('are limited per reader, since each one fetches someone else’s site', async () => {
      const limited = await makeApp(
        infra,
        { LIMIT_DISCOVER_PER_USER_PER_HOUR: '2' },
        { feeds: { resolver: fakeResolver } },
      );
      try {
        const { cookie } = await verifiedUser(limited);
        const ask = () =>
          limited.app.inject({
            method: 'POST',
            url: '/api/subscriptions/discover',
            headers: { cookie, origin: 'http://localhost:8080' },
            payload: { url: 'blog.test' },
          });
        expect((await ask()).json()).toEqual({
          kind: 'feed',
          feed: { url: 'https://blog.test/feed.xml', title: 'blog.test' },
        });
        await ask();
        const third = await ask();
        expect(third.statusCode).toBe(429);
        expect(third.headers['retry-after']).toBeDefined();
      } finally {
        await limited.app.close();
      }
    });
  });
});
