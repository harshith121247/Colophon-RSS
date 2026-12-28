import { CATALOG, type CatalogResponse } from '@colophon/contracts';
import { entryEnclosures } from '@colophon/db';
import { factories } from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeApp, startInfra, verifiedUser, type Infra, type TestApp } from './testing/app';

const url = (id: string) => CATALOG.flatMap((t) => t.sites).find((s) => s.id === id)!.feedUrl;

describeIntegration('websites to pick from', () => {
  let infra: Infra;
  let t: TestApp;

  beforeAll(async () => {
    infra = await startInfra();
    t = await makeApp(infra, { QUOTA_MAX_SUBSCRIPTIONS: '3', LIMIT_SIGNUP_PER_IP_PER_HOUR: '50' });
    const f = factories(t.core);
    const picture = `/api/img/k1/${'a'.repeat(43)}/aHR0cHM`;
    const nasa = await f.feed({ url: url('nasa'), siteIconUrl: 'https://nasa.test/i.png' });
    await f.entries(nasa.id, 1, () => ({ contentHtml: `<img src="${picture}">` }));
    const space = await f.feed({ url: url('space-com') });
    const [article] = await f.entries(space.id, 1);
    await t.core.db.insert(entryEnclosures).values({
      entryId: article!.id,
      url: 'https://space.test/photo.jpg',
      mimeType: 'image/*',
    });
    await f.feed({ url: url('nature'), healthState: 'dead' });
    await f.feed({ url: url('phys-org'), consecutiveFailures: 2 });
  }, 120_000);
  afterAll(async () => {
    await t.app.close();
    await infra.stop();
  });

  async function reader() {
    const { cookie } = await verifiedUser(t);
    const call = async (method: 'GET' | 'POST', path: string, payload?: object) => {
      const res = await t.app.inject({
        method,
        url: path,
        headers: { cookie, origin: 'http://localhost:8080' },
        ...(payload ? { payload } : {}),
      });
      return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
    };
    const topics = async () => (await call('GET', '/api/catalog')).body as CatalogResponse;
    const library = async () => ({
      folders: (await call('GET', '/api/folders')).body.folders as { id: string; name: string }[],
      subscriptions: (await call('GET', '/api/subscriptions')).body.subscriptions as {
        title: string;
        folderId: string | null;
      }[],
    });
    return { call, topics, library };
  }

  it('offers websites by topic, with an icon and photo of ours, and hides broken ones', async () => {
    const { topics } = await reader();
    const science = (await topics()).topics.find((x) => x.id === 'science')!;
    // From an article's text, and one its feed attached beside the text; ours either way.
    expect(science.images).toHaveLength(2);
    for (const src of science.images) expect(src).toMatch(/^\/api\/img\//);
    expect(science.sites.find((s) => s.id === 'nasa')?.icon).toMatch(/^\/api\/img\//);
    const ids = science.sites.map((s) => s.id);
    // One is gone for good, one has never worked; one was simply not fetched yet.
    expect(ids).not.toContain('nature');
    expect(ids).not.toContain('phys-org');
    expect(ids).toContain('quanta');
  });

  it('follows them into topic folders, reusing one of that name, and one undo reverts it', async () => {
    const me = await reader();
    await me.call('POST', '/api/folders', { name: 'comics AND fun' });
    const followed = await me.call('POST', '/api/catalog/follow', {
      sites: ['nasa', 'xkcd'],
      folder: { kind: 'topics' },
    });
    expect(followed.body).toEqual({ added: 2, skipped: 0 });
    const { folders, subscriptions } = await me.library();
    expect(folders.map((f) => f.name).sort()).toEqual(['Science and space', 'comics AND fun']);
    const xkcd = subscriptions.find((s) => s.title === 'xkcd');
    expect(xkcd?.folderId).toBe(folders.find((f) => f.name === 'comics AND fun')?.id);
    expect(
      (await me.topics()).topics.flatMap((x) => x.sites).filter((s) => s.following),
    ).toHaveLength(2);
    // Nobody else is affected.
    const other = await reader();
    expect((await other.topics()).topics.flatMap((x) => x.sites).some((s) => s.following)).toBe(
      false,
    );

    await me.call('POST', '/api/undo');
    const after = await me.library();
    expect(after.subscriptions).toEqual([]);
    expect(after.folders.map((f) => f.name)).toEqual(['comics AND fun']);
  });

  it('fetches a website nobody followed as soon as somebody does', async () => {
    const later = new Date(t.core.clock.nowMs() + 20 * 3_600_000);
    const feed = await factories(t.core).feed({ url: url('quanta'), nextFetchAt: later });
    const me = await reader();
    await me.call('POST', '/api/catalog/follow', { sites: ['quanta'], folder: { kind: 'none' } });
    const now = await t.core.db.query.feeds.findFirst({ where: (f, { eq }) => eq(f.id, feed.id) });
    expect(now?.nextFetchAt.getTime()).toBeLessThanOrEqual(t.core.clock.nowMs());
  });

  it('skips what is already followed, and adds nothing when they don’t all fit', async () => {
    const me = await reader();
    const follow = (sites: string[]) =>
      me.call('POST', '/api/catalog/follow', { sites, folder: { kind: 'new', name: 'Mine' } });
    expect((await follow(['nasa'])).body).toEqual({ added: 1, skipped: 0 });
    expect((await follow(['nasa', 'xkcd'])).body).toEqual({ added: 1, skipped: 1 });
    const tooMany = await follow(['smbc', 'oatmeal']);
    expect(tooMany.status).toBe(429);
    expect(JSON.stringify(tooMany.body)).toContain('room for 1 more');
    expect((await me.library()).subscriptions).toHaveLength(2);
  });

  it('explores new articles from websites one doesn’t follow, and only those', async () => {
    const f = factories(t.core);
    const add = async (site: string, titles: string[], days = 1) => {
      const feed = await f.feed({ url: url(site), title: `${site} raw` });
      const at = new Date(t.core.clock.nowMs() - days * 86_400_000);
      return f.entries(feed.id, titles.length, (i) => ({ title: titles[i]!, publishedAt: at }));
    };
    const busy = await add(
      'dezeen',
      Array.from({ length: 20 }, (_, i) => `busy ${String(i)}`),
    );
    const [rare] = await add('design-milk', ['rare']);
    await add('core77', ['old news'], 40);
    const outside = await f.feed({ url: 'https://not-offered.test/feed' });
    const [hidden] = await f.entries(outside.id, 1);

    const me = await reader();
    interface Listed {
      id: number;
      title: string;
      read: boolean;
      feed: { title: string };
    }
    const explore = async (topic = 'design') =>
      (await me.call('GET', `/api/explore?topic=${topic}`)).body.items as Listed[];
    const act = (id: number, action: string) =>
      me.call('POST', '/api/entries/state', { ids: [id], action });

    const all = await explore();
    const titles = all.map((i) => i.title);
    // Every website's newest first, no more than a dozen of one, and nothing old.
    expect(titles.slice(0, 2).sort()).toEqual(['busy 19', 'rare']);
    expect(titles).toHaveLength(13);
    expect(all[0]).toMatchObject({ read: false, feed: { subscriptionId: null } });
    expect(all.map((i) => i.feed.title)).toContain('Dezeen');
    expect((await explore('food')).length).toBe(0);
    expect(await explore('no-such-topic')).toEqual([]);

    const opened = await me.call('GET', `/api/entries/${String(rare!.id)}`);
    expect(opened.body).toMatchObject({ read: false, catalogSite: 'design-milk' });
    expect((await act(rare!.id, 'read')).body).toEqual({ changed: 1 });
    expect((await act(busy[19]!.id, 'star')).body).toEqual({ changed: 1 });
    const left = (await explore()).map((i) => i.title);
    expect(left).toHaveLength(11);
    expect(left).not.toContain('rare');
    expect(left).not.toContain('busy 19');
    expect((await me.call('GET', '/api/entries?view=starred')).body.items).toHaveLength(1);

    // Feeds outside the list stay private to those who follow them.
    expect((await me.call('GET', `/api/entries/${String(hidden!.id)}`)).status).toBe(404);
    expect((await act(hidden!.id, 'star')).status).toBe(404);

    // What is followed leaves Explore.
    await me.call('POST', '/api/catalog/follow', { sites: ['dezeen'], folder: { kind: 'none' } });
    expect(await explore()).toEqual([]);
    const mine = await me.call('GET', `/api/entries/${String(busy[18]!.id)}`);
    expect(mine.body).toMatchObject({ catalogSite: null });
  });

  it('finds websites by what they wrote about lately, when no topic is called that', async () => {
    const f = factories(t.core);
    /** As the content job stores it: A for the title's words, C for the text's. */
    const add = async (feedUrl: string, titles: string[]) => {
      const feed = await f.feed({ url: feedUrl });
      await f.entries(feed.id, titles.length, (i) => ({
        title: titles[i]!,
        searchVector: [
          /penguin/i.test(titles[i]!) ? "'penguin':1A" : '',
          /census/i.test(titles[i]!) ? "'census':2A" : '',
          "'walrus':9C",
        ].join(' '),
      }));
    };
    await add(url('longreads'), ['Penguins on the move', 'A penguin census', 'Old coins']);
    await add(url('boing-boing'), ['The town that loves penguins']);
    await add('https://private.test/secret', ['My penguin diary']);
    const me = await reader();
    const about = async (q: string) =>
      (await me.call('GET', `/api/catalog/writing-about?q=${encodeURIComponent(q)}`)).body.sites;
    // Most articles first, with the newest one; never a feed that isn't on offer.
    expect(await about('penguin')).toEqual([
      { id: 'longreads', article: 'A penguin census' },
      { id: 'boing-boing', article: 'The town that loves penguins' },
    ]);
    expect(await about('penguin census')).toHaveLength(1);
    // A word deep in the text is only a mention.
    expect(await about('walruses')).toEqual([]);
    expect(await about("'; drop table --")).toEqual([]);
    expect((await me.call('GET', '/api/catalog/writing-about?q=')).status).toBe(400);
  });

  it('refuses unknown websites and other readers’ folders', async () => {
    const owner = await reader();
    await owner.call('POST', '/api/folders', { name: 'Private' });
    const folderId = (await owner.library()).folders[0]?.id;
    const me = await reader();
    const into = await me.call('POST', '/api/catalog/follow', {
      sites: ['nasa'],
      folder: { kind: 'existing', id: folderId },
    });
    expect(into.status).toBe(404);
    const unknown = await me.call('POST', '/api/catalog/follow', {
      sites: ['nasa', 'http://169.254.169.254/'],
      folder: { kind: 'none' },
    });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect((await me.library()).subscriptions).toEqual([]);
  });
});
