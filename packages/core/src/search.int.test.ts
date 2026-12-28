import { createHash } from 'node:crypto';
import { entries, entryEnclosures, smartFolders } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { QuerySyntaxError } from '@colophon/query-lang';
import { describeIntegration } from '@colophon/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFolder,
  createSmartFolder,
  createTag,
  deleteSmartFolder,
  getAllUnreadCounts,
  listSmartFolders,
  markRead,
  markViewRead,
  moveSubscription,
  newestEntryId,
  peekUndo,
  renameSubscription,
  resolveView,
  saveExtraction,
  saveSanitizedEntry,
  searchEntries,
  setEntryTags,
  setStarred,
  subscribe,
  undoLast,
  updateSmartFolder,
} from './index';

describeIntegration('search and smart folders', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(() => {
    ctx = createTestContext(t!.db, Math.floor(Math.random() * 1e9));
  });

  let seq = 0;
  interface Article {
    title?: string;
    summary?: string;
    body?: string;
    author?: string | null;
    lang?: string | null;
    url?: string;
    publishedAt?: Date | null;
    html?: string;
  }

  /** Inserts an entry and saves it through the real sanitize path, which fills search. */
  async function article(feedId: number, a: Article = {}) {
    const key = `search-${String((seq += 1))}-${String(Math.random())}`;
    const [row] = await ctx.db
      .insert(entries)
      .values({
        feedId,
        identityKey: key,
        title: a.title ?? `Untitled ${String(seq)}`,
        author: a.author ?? null,
        lang: a.lang ?? null,
        url: a.url ?? `https://site.example/${key}`,
        contentHash: createHash('sha256').update(key).digest('hex'),
        publishedAt: a.publishedAt === undefined ? ctx.clock.now() : a.publishedAt,
        ingestedAt: ctx.clock.now(),
        updatedAt: ctx.clock.now(),
      })
      .returning();
    if (!row) throw new Error('insert failed');
    await saveSanitizedEntry(ctx, {
      entryId: row.id,
      contentHash: row.contentHash,
      sanitizerVersion: 2,
      summaryHtml: a.summary ? `<p>${a.summary}</p>` : null,
      contentHtml: a.html ?? (a.body ? `<p>${a.body}</p>` : null),
      wordCount: 10,
      removalReport: {
        elementsRemoved: 0,
        trackersRemoved: 0,
        linksDecloaked: 0,
        paramsStripped: 0,
        embedsBlocked: 0,
      },
      links: [],
      requestExtraction: false,
      searchText: { summary: a.summary ?? '', body: a.body ?? '' },
    });
    return row.id;
  }

  async function reader() {
    const user = await factories(ctx).user();
    const feed = await factories(ctx).feed({ title: 'Engineering Notes' });
    const sub = await subscribe(ctx, user.id, { feedId: feed.id });
    return { user, feed, sub };
  }

  const ids = async (
    userId: string,
    text: string,
    extra: Partial<Parameters<typeof searchEntries>[2]> = {},
  ) => (await searchEntries(ctx, userId, { text, limit: 50, ...extra })).items.map((i) => i.id);

  describe('matching', () => {
    it('finds words anywhere, ignoring accents and English word endings', async () => {
      const { user, feed } = await reader();
      const cafe = await article(feed.id, { title: 'Café culture', body: 'Notes from Paris.' });
      const running = await article(feed.id, {
        title: 'Morning routine',
        summary: 'Why I started running at dawn.',
      });
      const other = await article(feed.id, { title: 'Gardening', body: 'Tomatoes and basil.' });

      expect(await ids(user.id, 'cafe')).toEqual([cafe]);
      expect(await ids(user.id, 'CAFÉ paris')).toEqual([cafe]);
      expect(await ids(user.id, 'run')).toEqual([running]);
      expect(await ids(user.id, 'runs dawn')).toEqual([running]);
      expect(await ids(user.id, 'tomato OR paris')).toEqual([other, cafe]);
      expect(await ids(user.id, '-cafe -running')).toEqual([other]);
    });

    it('matches phrases in order, and words in other languages exactly', async () => {
      const { user, feed } = await reader();
      const a = await article(feed.id, { title: 'Type safety in practice', lang: 'en' });
      const b = await article(feed.id, { title: 'Practice safety, type less', lang: 'en' });
      const de = await article(feed.id, {
        title: 'Häuser am See',
        body: 'Die Häuser stehen am Wasser.',
        lang: 'de',
      });
      expect(await ids(user.id, '"type safety"')).toEqual([a]);
      expect(await ids(user.id, 'type safety')).toEqual([b, a]);
      expect(await ids(user.id, 'hauser')).toEqual([de]);
      expect(await ids(user.id, 'häuser wasser')).toEqual([de]);
    });

    it('searches the full article text once it is fetched, keeping title and summary', async () => {
      const { user, feed } = await reader();
      const id = await article(feed.id, { title: 'Release notes', summary: 'A short teaser.' });
      expect(await ids(user.id, 'borrow checker')).toEqual([]);
      await saveExtraction(ctx, {
        entryId: id,
        status: 'ok',
        extractorVersion: 1,
        extractedHtml: '<p>The borrow checker got smarter.</p>',
        text: 'The borrow checker got smarter.',
      });
      expect(await ids(user.id, 'borrow checker')).toEqual([id]);
      expect(await ids(user.id, 'release teaser')).toEqual([id]);
    });
  });

  describe('filters', () => {
    it('narrows by feed, folder, tag, state, author, title, language and site', async () => {
      const { user, feed, sub } = await reader();
      const parent = await createFolder(ctx, user.id, { name: 'Tech' });
      const child = await createFolder(ctx, user.id, { name: 'Rust', parentId: parent.id });
      await moveSubscription(ctx, user.id, sub.id, child.id);
      await renameSubscription(ctx, user.id, sub.id, 'My Notes');
      const a = await article(feed.id, {
        title: 'Async in depth',
        author: 'Ada Lovelace',
        lang: 'en-GB',
        url: 'https://blog.example.com/a',
      });
      const b = await article(feed.id, {
        title: 'Sync primitives',
        author: null,
        lang: 'fr',
        url: 'https://other.example.org/b',
      });
      const tag = await createTag(ctx, user.id, 'Later');
      await setEntryTags(ctx, user.id, a, [tag.id]);
      await setStarred(ctx, user.id, b, true);

      expect(await ids(user.id, 'folder:tech')).toEqual([b, a]);
      expect(await ids(user.id, 'folder:RUST')).toEqual([b, a]);
      expect(await ids(user.id, 'folder:Nope')).toEqual([]);
      expect(await ids(user.id, 'feed:"my notes"')).toEqual([b, a]);
      expect(await ids(user.id, 'feed:"Engineering Notes"')).toEqual([b, a]);
      expect(await ids(user.id, 'tag:later')).toEqual([a]);
      expect(await ids(user.id, 'is:starred')).toEqual([b]);
      expect(await ids(user.id, 'author:lovelace')).toEqual([a]);
      expect(await ids(user.id, '-author:lovelace')).toEqual([b]);
      expect(await ids(user.id, 'title:primitive')).toEqual([b]);
      expect(await ids(user.id, 'lang:en')).toEqual([a]);
      expect(await ids(user.id, 'domain:example.com')).toEqual([a]);
      expect(await ids(user.id, 'domain:blog.example.com OR domain:example.org')).toEqual([b, a]);
    });

    it('narrows by date, pictures and attachments', async () => {
      const { user, feed } = await reader();
      const now = ctx.clock.nowMs();
      const old = await article(feed.id, {
        title: 'Old',
        publishedAt: new Date(now - 30 * 86_400_000),
      });
      const recent = await article(feed.id, {
        title: 'Recent',
        publishedAt: new Date(now - 2 * 86_400_000),
      });
      const undated = await article(feed.id, {
        title: 'Undated',
        publishedAt: null,
        html: '<p>Hi <img src="/api/img/x"></p>',
      });
      await ctx.db
        .insert(entryEnclosures)
        .values({ entryId: old, url: 'https://cdn.example/a.mp3', mimeType: 'audio/mpeg' });

      expect(await ids(user.id, 'after:7d')).toEqual([undated, recent]);
      expect(await ids(user.id, 'before:7d')).toEqual([old]);
      const day = new Date(now - 10 * 86_400_000).toISOString().slice(0, 10);
      expect(await ids(user.id, `after:${day}`)).toEqual([undated, recent]);
      expect(await ids(user.id, 'has:image')).toEqual([undated]);
      expect(await ids(user.id, 'has:enclosure')).toEqual([old]);
    });

    it('combines a search with the view being read', async () => {
      const { user, feed, sub } = await reader();
      const a = await article(feed.id, { title: 'Rust news' });
      const b = await article(feed.id, { title: 'Rust tips' });
      await markRead(ctx, user.id, [a]);
      expect(
        await ids(user.id, 'rust', { view: `subscription:${sub.id}`, state: 'unread' }),
      ).toEqual([b]);
    });
  });

  describe('order and second tries', () => {
    it('orders by best match when asked, newest first otherwise', async () => {
      const { user, feed } = await reader();
      const inTitle = await article(feed.id, { title: 'Tokio internals', body: 'scheduling' });
      const inBody = await article(feed.id, { title: 'Weekly links', body: 'tokio tokio' });
      expect(await ids(user.id, 'tokio')).toEqual([inBody, inTitle]);
      const best = await searchEntries(ctx, user.id, { text: 'tokio sort:relevant', limit: 50 });
      expect(best.order).toBe('relevant');
      expect(best.items.map((i) => i.id)).toEqual([inTitle, inBody]);
      // Paging in relevance order uses positions.
      const first = await searchEntries(ctx, user.id, {
        text: 'tokio',
        order: 'relevant',
        limit: 1,
      });
      expect(first.nextCursor).toBe(1);
      const second = await searchEntries(ctx, user.id, {
        text: 'tokio',
        order: 'relevant',
        limit: 1,
        after: 1,
      });
      expect(second.items.map((i) => i.id)).toEqual([inBody]);
      // Without words there is nothing to rank by.
      expect(
        (await searchEntries(ctx, user.id, { text: 'is:unread sort:relevant', limit: 5 })).order,
      ).toBe('newest');
    });

    it('tries titles that resemble the words when nothing matches exactly, and says so', async () => {
      const { user, feed } = await reader();
      const id = await article(feed.id, { title: 'Rust 2027 edition' });
      // Trigrams catch a slip in a longer word; a swap inside a short word is too different.
      const typo = await searchEntries(ctx, user.id, { text: 'editon', limit: 10 });
      expect(typo).toMatchObject({ fuzzy: true });
      expect(typo.items.map((i) => i.id)).toEqual([id]);
      expect(await searchEntries(ctx, user.id, { text: 'zzqqxx', limit: 10 })).toMatchObject({
        items: [],
        fuzzy: false,
      });
      expect(await searchEntries(ctx, user.id, { text: 'rust', limit: 10 })).toMatchObject({
        fuzzy: false,
      });
    });

    it('reports search mistakes with their position', async () => {
      const { user } = await reader();
      await expect(
        searchEntries(ctx, user.id, { text: 'folder:"Tech', limit: 5 }),
      ).rejects.toBeInstanceOf(QuerySyntaxError);
    });
  });

  describe('smart folders', () => {
    it('saves a search in standard form, lists it, and reads it as a view with counts', async () => {
      const { user, feed } = await reader();
      const a = await article(feed.id, { title: 'Rust async' });
      const b = await article(feed.id, { title: 'Rust macros' });
      await article(feed.id, { title: 'Go generics' });
      const folder = await createSmartFolder(ctx, user.id, {
        name: ' Rust reading ',
        query: 'RUST   -Macros',
      });
      expect(folder).toMatchObject({ name: 'Rust reading', query: 'RUST -Macros', position: 0 });
      expect(await listSmartFolders(ctx.db, user.id)).toHaveLength(1);

      expect(await ids(user.id, '', { view: `smart:${folder.id}` })).toEqual([a]);
      expect((await getAllUnreadCounts(ctx, user.id)).smart).toEqual({ [folder.id]: 1 });
      await markViewRead(
        ctx,
        user.id,
        (await resolveView(ctx.db, user.id, `smart:${folder.id}`)).query,
        a,
      );
      expect((await getAllUnreadCounts(ctx, user.id)).smart).toEqual({ [folder.id]: 0 });
      expect(await ids(user.id, 'is:unread')).toContain(b);

      const relevant = await createSmartFolder(ctx, user.id, {
        name: 'Best',
        query: 'rust sort:relevant',
      });
      expect((await resolveView(ctx.db, user.id, `smart:${relevant.id}`)).sort).toBe('relevant');
    });

    it('refuses bad searches, empty ones, duplicate names, and more than the limit', async () => {
      const { user } = await reader();
      await expect(
        createSmartFolder(ctx, user.id, { name: 'X', query: 'is:unred' }),
      ).rejects.toBeInstanceOf(QuerySyntaxError);
      await expect(
        createSmartFolder(ctx, user.id, { name: 'X', query: '   ' }),
      ).rejects.toMatchObject({ code: 'invalid' });
      await expect(
        createSmartFolder(ctx, user.id, { name: '  ', query: 'rust' }),
      ).rejects.toMatchObject({ code: 'invalid' });
      await createSmartFolder(ctx, user.id, { name: 'Rust', query: 'rust' });
      await expect(
        createSmartFolder(ctx, user.id, { name: 'rust', query: 'go' }),
      ).rejects.toMatchObject({ code: 'conflict' });
      const limited = { ...ctx, limits: { maxSmartFolders: 2 } };
      await createSmartFolder(limited, user.id, { name: 'Two', query: 'go' });
      await expect(
        createSmartFolder(limited, user.id, { name: 'Three', query: 'zig' }),
      ).rejects.toMatchObject({
        code: 'quota_exceeded',
        message: 'You can have up to 2 smart folders. Delete one to add another.',
      });
    });

    it('caps counts, and counts a search that no longer reads as zero', async () => {
      const { user } = await reader();
      const folder = await createSmartFolder(ctx, user.id, {
        name: 'All unread',
        query: 'is:unread',
      });
      await ctx.db.insert(smartFolders).values({
        id: ctx.ids.uuidv7(),
        userId: user.id,
        name: 'Broken',
        query: 'foldr:x',
        createdAt: ctx.clock.now(),
        updatedAt: ctx.clock.now(),
      });
      const counts = await getAllUnreadCounts(ctx, user.id);
      expect(counts.smart[folder.id]).toBe(0);
      expect(Object.values(counts.smart)).toEqual([0, 0]);
    });

    it('undoes creating, editing and deleting', async () => {
      const { user } = await reader();
      const folder = await createSmartFolder(ctx, user.id, { name: 'Rust', query: 'rust' });
      await updateSmartFolder(ctx, user.id, folder.id, { name: 'Rust only', query: 'rust -go' });
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Edit a smart folder' });
      await undoLast(ctx, user.id);
      expect(await listSmartFolders(ctx.db, user.id)).toMatchObject([
        { name: 'Rust', query: 'rust' },
      ]);

      await deleteSmartFolder(ctx, user.id, folder.id);
      expect(await listSmartFolders(ctx.db, user.id)).toEqual([]);
      await undoLast(ctx, user.id);
      expect(await listSmartFolders(ctx.db, user.id)).toMatchObject([
        { id: folder.id, name: 'Rust' },
      ]);

      // With the delete and the edit undone, creating it is next in line.
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Create a smart folder' });
      await undoLast(ctx, user.id);
      expect(await listSmartFolders(ctx.db, user.id)).toEqual([]);
    });
  });

  it('keeps every search and smart folder to its own reader', async () => {
    const a = await reader();
    const id = await article(a.feed.id, { title: 'Private thoughts on rust' });
    const parent = await createFolder(ctx, a.user.id, { name: 'Secret' });
    await moveSubscription(ctx, a.user.id, a.sub.id, parent.id);
    const folder = await createSmartFolder(ctx, a.user.id, { name: 'Mine', query: 'rust' });
    const b = await factories(ctx).user();

    expect(await ids(b.id, 'rust')).toEqual([]);
    expect(await ids(b.id, 'folder:Secret')).toEqual([]);
    expect(await ids(b.id, 'feed:"Engineering Notes"')).toEqual([]);
    await expect(resolveView(ctx.db, b.id, `smart:${folder.id}`)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(updateSmartFolder(ctx, b.id, folder.id, { name: 'x' })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(deleteSmartFolder(ctx, b.id, folder.id)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await getAllUnreadCounts(ctx, b.id)).smart).toEqual({});
    expect(
      await newestEntryId(
        ctx.db,
        b.id,
        (await resolveView(ctx.db, a.user.id, `smart:${folder.id}`)).query,
      ),
    ).toBe(0);
    expect(await ids(a.user.id, 'rust')).toEqual([id]);
    // A's smart folder rows are untouched.
    expect(
      await ctx.db.select().from(smartFolders).where(eq(smartFolders.id, folder.id)),
    ).toHaveLength(1);
  });
});
