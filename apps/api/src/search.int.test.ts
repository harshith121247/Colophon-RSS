import { saveSanitizedEntry } from '@colophon/core';
import { factories } from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Resolver } from './feeds/resolve';
import { makeApp, startInfra, verifiedUser, type Infra, type TestApp } from './testing/app';

const ORIGIN = 'http://localhost:8080';

const resolver: Resolver = {
  resolve: (input) => {
    const host = new URL(input.startsWith('http') ? input : `https://${input}`).host;
    return Promise.resolve({
      kind: 'feed',
      feed: { url: `https://${host}/feed.xml`, title: host },
    });
  },
};

describeIntegration('search API', () => {
  let infra: Infra;
  let t: TestApp;

  beforeAll(async () => {
    infra = await startInfra();
    t = await makeApp(
      infra,
      { LIMIT_SIGNUP_PER_IP_PER_HOUR: '100', QUOTA_MAX_SMART_FOLDERS: '3' },
      { feeds: { resolver } },
    );
  }, 120_000);

  afterAll(async () => {
    await t.app.close();
    await infra.stop();
  });

  type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  const as = (cookie: string) => async (method: Method, url: string, payload?: unknown) => {
    const res = await t.app.inject({
      method,
      url,
      headers: { cookie, origin: ORIGIN },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: res.statusCode, body: res.body ? res.json<Record<string, unknown>>() : {} };
  };

  /** A reader following one feed whose articles have these titles (oldest first), search-ready. */
  async function readerWith(titles: string[]) {
    const { cookie } = await verifiedUser(t);
    const call = as(cookie);
    const host = `s-${String(Math.random()).slice(2, 10)}.test`;
    const sub = (await call('POST', '/api/subscriptions', { url: host })).body.subscription as {
      id: string;
      feedId: number;
    };
    const rows = await factories(t.core).entries(sub.feedId, titles.length, (i) => ({
      title: titles[i] ?? '',
    }));
    const ids: number[] = [];
    for (const row of rows) {
      const title = row.title ?? '';
      await saveSanitizedEntry(t.core, {
        entryId: row.id,
        contentHash: row.contentHash,
        sanitizerVersion: 2,
        summaryHtml: null,
        contentHtml: `<p>${title}</p>`,
        wordCount: 3,
        removalReport: {
          elementsRemoved: 0,
          trackersRemoved: 0,
          linksDecloaked: 0,
          paramsStripped: 0,
          embedsBlocked: 0,
        },
        links: [],
        requestExtraction: false,
        searchText: { summary: '', body: '' },
      });
      ids.push(row.id);
    }
    return { call, sub, ids };
  }

  const itemIds = (body: Record<string, unknown>) =>
    (body.items as { id: number }[]).map((i) => i.id);

  it('searches with q=, within a view, in either order, and says when it guessed', async () => {
    const { call, sub, ids } = await readerWith([
      'Tokio internals',
      'Weekly links: tokio, tokio',
      'Rust 2027 edition',
    ]);
    const [internals, links, edition] = ids as [number, number, number];

    const res = await call('GET', `/api/entries?q=${encodeURIComponent('tokio -weekly')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ order: 'newest', fuzzy: false });
    expect(itemIds(res.body)).toEqual([internals]);

    expect(
      itemIds((await call('GET', `/api/entries?view=subscription:${sub.id}&q=tokio`)).body),
    ).toEqual([links, internals]);
    const ranked = await call('GET', '/api/entries?q=tokio&order=relevant');
    expect(ranked.body).toMatchObject({ order: 'relevant' });

    const typo = await call('GET', '/api/entries?q=editon');
    expect(typo.body).toMatchObject({ fuzzy: true });
    expect(itemIds(typo.body)).toEqual([edition]);

    const bad = await call('GET', `/api/entries?q=${encodeURIComponent('foldr:Tech')}`);
    expect(bad).toMatchObject({
      status: 400,
      body: {
        error: { code: 'invalid', message: 'There’s no “foldr:” filter. Did you mean “folder:”?' },
      },
    });
  });

  it('checks a search as it is typed, showing where the problem is', async () => {
    const { call } = await readerWith([]);
    expect(
      (await call('GET', `/api/query/check?q=${encodeURIComponent('Folder:Tech   -go')}`)).body,
    ).toEqual({
      ok: true,
      normalized: 'folder:Tech -go',
    });
    expect(
      (await call('GET', `/api/query/check?q=${encodeURIComponent('rust "async')}`)).body,
    ).toEqual({
      ok: false,
      error: { message: expect.stringMatching(/never closed/) as string, start: 5, end: 11 },
    });
  });

  it('saves smart folders, reads them as views with counts, marks them read, and undoes', async () => {
    const { call, ids } = await readerWith(['Rust async', 'Rust macros', 'Go generics']);
    const [async_, macros] = ids as [number, number];

    const created = await call('POST', '/api/smart-folders', {
      name: 'Rust',
      query: 'rust  -MACROS',
    });
    expect(created).toMatchObject({ status: 201, body: { name: 'Rust', query: 'rust -MACROS' } });
    const id = created.body.id as string;
    expect((await call('GET', '/api/smart-folders')).body).toMatchObject({
      smartFolders: [{ id }],
    });
    expect(itemIds((await call('GET', `/api/entries?view=smart:${id}`)).body)).toEqual([async_]);
    expect((await call('GET', '/api/counts')).body).toMatchObject({ smart: { [id]: 1 } });

    // Mark just what a search shows.
    expect(
      (await call('POST', '/api/mark-read', { view: 'all', q: 'macros', upTo: macros })).body,
    ).toEqual({ changed: 1 });
    expect(
      (await call('POST', '/api/mark-read', { view: `smart:${id}`, upTo: async_ })).body,
    ).toEqual({ changed: 1 });
    expect((await call('GET', '/api/counts')).body).toMatchObject({ smart: { [id]: 0 }, total: 1 });

    expect((await call('PATCH', `/api/smart-folders/${id}`, { query: 'go' })).body).toMatchObject({
      query: 'go',
    });
    expect((await call('POST', '/api/undo')).body).toMatchObject({
      undone: { label: 'Edit a smart folder' },
    });
    expect((await call('DELETE', `/api/smart-folders/${id}`)).status).toBe(204);
    expect((await call('POST', '/api/undo')).body).toMatchObject({
      undone: { label: 'Delete a smart folder' },
    });
    expect((await call('GET', '/api/smart-folders')).body).toMatchObject({
      smartFolders: [{ id, query: 'rust -MACROS' }],
    });
  });

  it('refuses bad smart folders in plain words, and enforces the configured limit', async () => {
    const { call } = await readerWith([]);
    expect(
      (await call('POST', '/api/smart-folders', { name: 'X', query: 'is:unred' })).body,
    ).toMatchObject({
      error: {
        code: 'invalid',
        message: '“is:” takes unread, read, starred or saved, not “unred”.',
      },
    });
    expect((await call('POST', '/api/smart-folders', { name: 'X', query: '' })).status).toBe(400);
    await call('POST', '/api/smart-folders', { name: 'A', query: 'rust' });
    expect((await call('POST', '/api/smart-folders', { name: 'a', query: 'go' })).status).toBe(409);
    for (const name of ['B', 'C'])
      await call('POST', '/api/smart-folders', { name, query: 'rust' });
    expect(await call('POST', '/api/smart-folders', { name: 'D', query: 'rust' })).toMatchObject({
      status: 429,
      body: {
        error: {
          code: 'quota_exceeded',
          message: 'You can have up to 3 smart folders. Delete one to add another.',
        },
      },
    });
  });

  it('keeps searches and smart folders to their own reader', async () => {
    const a = await readerWith(['Private rust notes']);
    const smart = (await a.call('POST', '/api/smart-folders', { name: 'Mine', query: 'rust' })).body
      .id as string;
    const b = await readerWith([]);
    expect(itemIds((await b.call('GET', '/api/entries?q=rust')).body)).toEqual([]);
    expect((await b.call('GET', `/api/entries?view=smart:${smart}`)).status).toBe(404);
    expect((await b.call('PATCH', `/api/smart-folders/${smart}`, { name: 'x' })).status).toBe(404);
    expect((await b.call('DELETE', `/api/smart-folders/${smart}`)).status).toBe(404);
    expect(
      (await b.call('POST', '/api/mark-read', { view: `smart:${smart}`, upTo: a.ids[0] })).status,
    ).toBe(404);
    expect((await b.call('GET', '/api/smart-folders')).body).toEqual({ smartFolders: [] });
    expect(itemIds((await a.call('GET', `/api/entries?view=smart:${smart}`)).body)).toEqual(a.ids);
  });

  it('requires signing in', async () => {
    const id = '0190a8e2-7b3c-7d4e-8f00-123456789abc';
    for (const [method, url] of [
      ['GET', '/api/query/check?q=rust'],
      ['GET', '/api/smart-folders'],
      ['POST', '/api/smart-folders'],
      ['PATCH', `/api/smart-folders/${id}`],
      ['DELETE', `/api/smart-folders/${id}`],
    ] as const) {
      const res = await t.app.inject({
        method,
        url,
        headers: { origin: ORIGIN },
        payload: method === 'GET' ? undefined : {},
      });
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
  });
});
