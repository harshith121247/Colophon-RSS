import { createHash } from 'node:crypto';
import {
  entries,
  entryTags,
  entryUserState,
  feeds,
  folders,
  smartFolders,
  subscriptions,
  tags,
  userEvents,
} from '@colophon/db';
import { QuotaExceeded } from '@colophon/contracts';
import { QueryError } from '@colophon/query-lang';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { q } from '@colophon/query-lang';
import { describeIntegration } from '@colophon/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import * as fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKFILL_UNREAD,
  DomainError,
  UNDO_MAX_STEPS,
  createFolder,
  createSmartFolder,
  createTag,
  deleteSmartFolder,
  listSmartFolders,
  updateSmartFolder,
  deleteFolder,
  deleteTag,
  findOrCreateFeed,
  getEntry,
  getMarkers,
  getUnreadCounts,
  ingestFeedDocument,
  listEntries,
  markAllRead,
  markRead,
  markUnread,
  markViewRead,
  mergeDuplicateFeeds,
  moveSubscription,
  newestEntryId,
  peekUndo,
  renameFolder,
  renameSubscription,
  renameTag,
  retryFeed,
  setEntryTags,
  setMarker,
  setSaved,
  setStarred,
  subscribe,
  keepFeed,
  keepSaved,
  openEntries,
  undoLast,
  unsubscribe,
} from './index';

describeIntegration('reader domain (Phase 6)', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(() => {
    ctx = createTestContext(t!.db, Math.floor(Math.random() * 1e9));
    f = factories(ctx);
  });

  async function reader(feedCount = 2, entriesPerFeed = 4) {
    const user = await f.user();
    const subs = [];
    const ids: number[][] = [];
    for (let i = 0; i < feedCount; i++) {
      const feed = await f.feed();
      ids.push((await f.entries(feed.id, entriesPerFeed)).map((e) => e.id));
      subs.push(await subscribe(ctx, user.id, { feedId: feed.id }));
    }
    return { user, subs, ids };
  }

  const all = async (userId: string, query = q.all()) =>
    (await listEntries(ctx.db, userId, { query, limit: 200 })).items.map((i) => i.id);

  describe('the article list', () => {
    it('lists the user’s entries newest first, with paging both ways', async () => {
      const { user, ids } = await reader(2, 3);
      const everything = ids.flat().sort((a, b) => b - a);
      expect(await all(user.id)).toEqual(everything);
      const first = await listEntries(ctx.db, user.id, { limit: 4 });
      const second = await listEntries(ctx.db, user.id, { limit: 4, after: first.nextCursor ?? 0 });
      expect([...first.items, ...second.items].map((i) => i.id)).toEqual(everything);
      expect(second.nextCursor).toBeNull();
      const oldest = await listEntries(ctx.db, user.id, { limit: 2, order: 'oldest' });
      expect(oldest.items.map((i) => i.id)).toEqual(everything.slice(-2).reverse());
    });

    it('shows only cleaned entries, and never another user’s', async () => {
      const { user, ids, subs } = await reader(1, 3);
      const other = await reader(1, 2);
      await ctx.db.update(entries).set({ sanitizerVersion: 0 }).where(eq(entries.id, ids[0]![0]!));
      expect(await all(user.id)).toEqual(ids[0]!.slice(1).reverse());
      expect(await all(user.id, q.subscription(other.subs[0]!.id))).toEqual([]);
      await expect(getEntry(ctx.db, user.id, other.ids[0]![0]!)).rejects.toMatchObject({
        code: 'not_found',
      });
      await expect(getEntry(ctx.db, user.id, ids[0]![0]!)).rejects.toMatchObject({
        code: 'not_found',
      });
      const detail = await getEntry(ctx.db, user.id, ids[0]![1]!);
      expect(detail).toMatchObject({
        contentHtml: expect.stringContaining('<p>Post') as string,
        tags: [],
      });
      expect(detail.feed.subscriptionId).toBe(subs[0]!.id);
    });

    it('filters by feed, folder (with child folders), tag, and state', async () => {
      const { user, subs, ids } = await reader(3, 2);
      const parent = await createFolder(ctx, user.id, { name: 'News' });
      const child = await createFolder(ctx, user.id, { name: 'Local', parentId: parent.id });
      await moveSubscription(ctx, user.id, subs[0]!.id, parent.id);
      await moveSubscription(ctx, user.id, subs[1]!.id, child.id);
      expect(new Set(await all(user.id, q.folder(parent.id)))).toEqual(
        new Set([...ids[0]!, ...ids[1]!]),
      );
      expect(new Set(await all(user.id, q.folder(child.id)))).toEqual(new Set(ids[1]));
      expect(await all(user.id, q.subscription(subs[2]!.id))).toEqual([...ids[2]!].reverse());

      const tag = await createTag(ctx, user.id, 'Later');
      await setEntryTags(ctx, user.id, ids[2]![0]!, [tag.id]);
      expect(await all(user.id, q.tag(tag.id))).toEqual([ids[2]![0]]);

      await markRead(ctx, user.id, [ids[0]![0]!]);
      await setStarred(ctx, user.id, [ids[1]![1]!], true);
      await setSaved(ctx, user.id, ids[2]![1]!, true);
      expect(await all(user.id, q.state('read'))).toEqual([ids[0]![0]]);
      expect(await all(user.id, q.state('unread'))).toHaveLength(5);
      expect(await all(user.id, q.state('starred'))).toEqual([ids[1]![1]]);
      expect(await all(user.id, q.state('saved'))).toEqual([ids[2]![1]]);
      expect(await all(user.id, q.and(q.folder(parent.id), q.state('unread')))).toHaveLength(3);
    });

    it('keeps starred and saved entries visible after unfollowing, as read', async () => {
      const { user, subs, ids } = await reader(1, 3);
      await setStarred(ctx, user.id, ids[0]![0]!, true);
      await unsubscribe(ctx, user.id, subs[0]!.id);
      const page = await listEntries(ctx.db, user.id, { limit: 50 });
      expect(page.items.map((i) => [i.id, i.starred, i.read, i.feed.subscriptionId])).toEqual([
        [ids[0]![0], true, true, null],
      ]);
    });

    it('unread counts agree with the lists, per feed and per folder', async () => {
      const { user, subs, ids } = await reader(3, 3);
      const folder = await createFolder(ctx, user.id, { name: 'A' });
      await moveSubscription(ctx, user.id, subs[0]!.id, folder.id);
      await moveSubscription(ctx, user.id, subs[1]!.id, folder.id);
      await markRead(ctx, user.id, [ids[0]![0]!, ids[2]![2]!]);
      await setStarred(ctx, user.id, ids[1]![0]!, true);
      await ctx.db.update(entries).set({ sanitizerVersion: 0 }).where(eq(entries.id, ids[1]![2]!));
      const counts = await getUnreadCounts(ctx.db, user.id);
      for (const sub of subs) {
        expect(counts.subscriptions[sub.id] ?? 0).toBe(
          (await all(user.id, q.and(q.subscription(sub.id), q.state('unread')))).length,
        );
      }
      expect(counts.folders[folder.id]).toBe(
        (await all(user.id, q.and(q.folder(folder.id), q.state('unread')))).length,
      );
      expect(counts).toMatchObject({ total: 6, starred: 1, saved: 0 });
      expect(await newestEntryId(ctx.db, user.id, q.folder(folder.id))).toBe(ids[1]![1]);
    });
  });

  describe('new subscriptions', () => {
    it(`show only the newest ${String(BACKFILL_UNREAD)} entries as unread`, async () => {
      const user = await f.user();
      const feed = await f.feed();
      const posts = await f.entries(feed.id, 15);
      await subscribe(ctx, user.id, { feedId: feed.id });
      const unread = await all(user.id, q.state('unread'));
      expect(unread).toEqual(
        posts
          .slice(-BACKFILL_UNREAD)
          .map((p) => p.id)
          .reverse(),
      );
    });

    it('a feed that was empty gives the same start once its first entries arrive', async () => {
      const user = await f.user();
      const feed = await f.feed();
      await subscribe(ctx, user.id, { feedId: feed.id });
      const doc = {
        title: 'Feed',
        siteUrl: null,
        language: null,
        updatePeriodSeconds: null,
        entries: Array.from({ length: 30 }, (_, i) => ({
          identityKey: `g:${String(i)}`,
          guid: String(i),
          url: `https://example.test/${String(i)}`,
          canonicalUrl: `https://example.test/${String(i)}`,
          title: `Post ${String(i)}`,
          author: null,
          summaryHtml: '<p>x</p>',
          contentHtml: null,
          publishedAt: new Date(ctx.clock.nowMs() - (30 - i) * 3600_000),
          publishedAtEstimated: false,
          language: null,
          enclosures: [],
        })),
      };
      await ingestFeedDocument(ctx, feed.id, doc as never, { fetchedAt: ctx.clock.now() });
      await ctx.db.update(entries).set({ sanitizerVersion: 1 }).where(eq(entries.feedId, feed.id));
      expect(await all(user.id, q.state('unread'))).toHaveLength(BACKFILL_UNREAD);
    });

    it('resolve an address through redirects and merges to the feed actually fetched', async () => {
      const real = await f.feed({ url: 'https://new.example/feed', canonicalUrl: null });
      await f.feed({ url: 'https://old.example/feed', canonicalUrl: 'https://new.example/feed' });
      expect((await findOrCreateFeed(ctx, 'https://new.example/feed')).id).toBe(real.id);
      const dup = await f.feed({ url: 'https://dup.example/feed', mergedIntoFeedId: real.id });
      expect((await findOrCreateFeed(ctx, dup.url)).id).toBe(real.id);
    });
  });

  describe('organizing', () => {
    it('renames subscriptions and manages tags', async () => {
      const { user, subs, ids } = await reader(1, 2);
      const renamed = await renameSubscription(ctx, user.id, subs[0]!.id, '  My feed ');
      expect(renamed.customTitle).toBe('My feed');
      expect((await renameSubscription(ctx, user.id, subs[0]!.id, '')).customTitle).toBeNull();

      const a = await createTag(ctx, user.id, 'Read later');
      const b = await createTag(ctx, user.id, 'Work');
      await expect(createTag(ctx, user.id, 'read LATER')).rejects.toMatchObject({
        code: 'conflict',
      });
      expect(await setEntryTags(ctx, user.id, ids[0]![0]!, [a.id, b.id])).toMatchObject({
        added: 2,
        removed: 0,
      });
      expect(await setEntryTags(ctx, user.id, ids[0]![0]!, [b.id])).toMatchObject({
        added: 0,
        removed: 1,
      });
      expect((await getEntry(ctx.db, user.id, ids[0]![0]!)).tags).toEqual([
        { id: b.id, name: 'Work' },
      ]);
      await renameTag(ctx, user.id, b.id, 'Job');
      await deleteTag(ctx, user.id, a.id);
      const stranger = await f.user();
      await expect(setEntryTags(ctx, stranger.id, ids[0]![0]!, [])).rejects.toMatchObject({
        code: 'not_found',
      });
      await expect(renameTag(ctx, stranger.id, b.id, 'x')).rejects.toMatchObject({
        code: 'not_found',
      });
    });

    it('markers only move forward and accept only known views', async () => {
      const { user, subs } = await reader(1, 1);
      expect(await setMarker(ctx, user.id, 'all', 50)).toBe(50);
      expect(await setMarker(ctx, user.id, 'all', 40)).toBe(50);
      await setMarker(ctx, user.id, `subscription:${subs[0]!.id}`, 7);
      expect(await getMarkers(ctx.db, user.id)).toEqual({
        all: 50,
        [`subscription:${subs[0]!.id}`]: 7,
      });
      await expect(setMarker(ctx, user.id, 'everything; drop table', 1)).rejects.toMatchObject({
        code: 'invalid',
      });
    });

    it('retries only broken feeds', async () => {
      const { user, subs } = await reader(1, 1);
      await expect(retryFeed(ctx, user.id, subs[0]!.id)).rejects.toMatchObject({ code: 'invalid' });
      await ctx.db
        .update(feeds)
        .set({ healthState: 'dead', consecutiveFailures: 9 })
        .where(eq(feeds.id, subs[0]!.feedId));
      await retryFeed(ctx, user.id, subs[0]!.id);
      const [feed] = await ctx.db.select().from(feeds).where(eq(feeds.id, subs[0]!.feedId));
      expect(feed).toMatchObject({ healthState: 'active', consecutiveFailures: 0 });
      const stranger = await f.user();
      await expect(retryFeed(ctx, stranger.id, subs[0]!.id)).rejects.toMatchObject({
        code: 'not_found',
      });
    });

    it('merges duplicate feeds, keeping each reader subscribed once', async () => {
      const survivor = await f.feed({ url: 'https://a.example/feed' });
      const dup = await f.feed({
        url: 'https://b.example/feed',
        canonicalUrl: 'https://a.example/feed',
      });
      await f.entries(survivor.id, 3);
      const onlyDup = await f.user();
      const both = await f.user();
      await subscribe(ctx, onlyDup.id, { feedId: dup.id });
      await subscribe(ctx, both.id, { feedId: dup.id });
      await subscribe(ctx, both.id, { feedId: survivor.id });
      const merged = await mergeDuplicateFeeds(ctx);
      expect(merged.merged).toBeGreaterThanOrEqual(1);
      expect(merged.subscriptionsMoved).toBeGreaterThanOrEqual(1);
      const rows = await ctx.db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.feedId, survivor.id));
      expect(rows.map((r) => r.userId).sort()).toEqual([onlyDup.id, both.id].sort());
      const [dupRow] = await ctx.db.select().from(feeds).where(eq(feeds.id, dup.id));
      expect(dupRow?.mergedIntoFeedId).toBe(survivor.id);
      expect(await mergeDuplicateFeeds(ctx)).toEqual({ merged: 0, subscriptionsMoved: 0 });
      // System merges are not offered for undo.
      expect(await peekUndo(ctx, onlyDup.id)).toMatchObject({ label: 'Follow a feed' });
    });
  });

  describe('mark all read in a view', () => {
    it('moves watermarks for whole subscriptions, one undo step, sparing newer entries', async () => {
      const { user, subs, ids } = await reader(2, 3);
      const folder = await createFolder(ctx, user.id, { name: 'F' });
      await moveSubscription(ctx, user.id, subs[0]!.id, folder.id);
      await moveSubscription(ctx, user.id, subs[1]!.id, folder.id);
      const upTo = await newestEntryId(ctx.db, user.id, q.folder(folder.id));
      const late = await f.entries(subs[0]!.feedId, 1);
      const result = await markViewRead(ctx, user.id, q.folder(folder.id), upTo);
      expect(result.changed).toBe(6);
      expect(await all(user.id, q.state('unread'))).toEqual([late[0]!.id]);
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Mark all as read in 2 feeds' });
      await undoLast(ctx, user.id);
      expect(await all(user.id, q.state('unread'))).toHaveLength(7);
      expect(ids.flat()).toHaveLength(6);
    });

    it('marks only matching entries in filtered views (a tag)', async () => {
      const { user, ids } = await reader(1, 4);
      const tag = await createTag(ctx, user.id, 'T');
      await setEntryTags(ctx, user.id, ids[0]![1]!, [tag.id]);
      const upTo = await newestEntryId(ctx.db, user.id, q.tag(tag.id));
      await markViewRead(ctx, user.id, q.tag(tag.id), upTo);
      expect(await all(user.id, q.state('read'))).toEqual([ids[0]![1]]);
    });
  });

  describe('undo', () => {
    it('reverses each kind of action and says what it is undoing', async () => {
      const { user, subs, ids } = await reader(1, 3);
      await markRead(ctx, user.id, ids[0]!);
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Mark 3 articles as read' });
      expect(await undoLast(ctx, user.id)).toMatchObject({ label: 'Mark 3 articles as read' });
      expect(await all(user.id, q.state('unread'))).toHaveLength(3);

      const folder = await createFolder(ctx, user.id, { name: 'Tech' });
      await moveSubscription(ctx, user.id, subs[0]!.id, folder.id);
      await deleteFolder(ctx, user.id, folder.id);
      await undoLast(ctx, user.id);
      const [restored] = await ctx.db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, subs[0]!.id));
      expect(restored?.folderId).toBe(folder.id);

      await unsubscribe(ctx, user.id, subs[0]!.id);
      await undoLast(ctx, user.id);
      expect(await all(user.id)).toHaveLength(3);
    });

    it('reaches back one day and at most 50 actions, and never undoes an undo', async () => {
      const { user, ids } = await reader(1, 2);
      await setStarred(ctx, user.id, ids[0]![0]!, true);
      ctx.clock.advance(25 * 3600_000);
      expect(await peekUndo(ctx, user.id)).toBeNull();
      expect(await undoLast(ctx, user.id)).toBeNull();

      for (let i = 0; i < UNDO_MAX_STEPS + 5; i++)
        await setStarred(ctx, user.id, ids[0]![1]!, i % 2 === 0);
      let undone = 0;
      while (await undoLast(ctx, user.id)) undone++;
      expect(undone).toBe(UNDO_MAX_STEPS);
      const undoEvents = await ctx.db
        .select({ n: sql<number>`count(*)::int` })
        .from(userEvents)
        .where(and(eq(userEvents.userId, user.id), eq(userEvents.source, 'undo')));
      expect(undoEvents[0]?.n).toBe(UNDO_MAX_STEPS);
    }, 30_000); // 55 actions and 50 undos, each its own transaction

    it('reports a name conflict instead of half-undoing', async () => {
      const { user, subs } = await reader(1, 1);
      const folder = await createFolder(ctx, user.id, { name: 'One' });
      await moveSubscription(ctx, user.id, subs[0]!.id, folder.id);
      await renameFolder(ctx, user.id, folder.id, 'Two');
      // A change undo doesn't know about (another device, a system change) took the name.
      const now = ctx.clock.now();
      await ctx.db.insert(folders).values({
        id: ctx.ids.uuidv7(),
        userId: user.id,
        name: 'one',
        createdAt: now,
        updatedAt: now,
      });
      await expect(undoLast(ctx, user.id)).rejects.toMatchObject({ code: 'conflict' });
      const names = (await ctx.db.select().from(folders).where(eq(folders.userId, user.id)))
        .map((x) => x.name)
        .sort();
      expect(names).toEqual(['Two', 'one']);
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Rename a folder' });
    });

    /** Everything undo must restore, minus timestamps of bookkeeping. */
    async function snapshot(userId: string) {
      const subs = await ctx.db
        .select({
          id: subscriptions.id,
          feedId: subscriptions.feedId,
          folderId: subscriptions.folderId,
          title: subscriptions.customTitle,
          watermark: subscriptions.readWatermarkEntryId,
          snoozed: subscriptions.tidySnoozedUntil,
        })
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .orderBy(asc(subscriptions.id));
      const fs = await ctx.db
        .select({
          id: folders.id,
          parentId: folders.parentId,
          name: folders.name,
          position: folders.position,
        })
        .from(folders)
        .where(eq(folders.userId, userId))
        .orderBy(asc(folders.id));
      const ts = await ctx.db
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(eq(tags.userId, userId))
        .orderBy(asc(tags.id));
      const ets = await ctx.db
        .select({ entryId: entryTags.entryId, tagId: entryTags.tagId })
        .from(entryTags)
        .where(eq(entryTags.userId, userId))
        .orderBy(asc(entryTags.entryId), asc(entryTags.tagId));
      const state = await ctx.db
        .select({
          entryId: entryUserState.entryId,
          read: entryUserState.readOverride,
          starred: entryUserState.starredAt,
          saved: entryUserState.savedAt,
          backAt: entryUserState.resurfaceAt,
          timesBack: entryUserState.resurfaceCount,
          lastBackAt: entryUserState.lastResurfacedAt,
        })
        .from(entryUserState)
        .where(eq(entryUserState.userId, userId))
        .orderBy(asc(entryUserState.entryId));
      const smart = await ctx.db
        .select({
          id: smartFolders.id,
          name: smartFolders.name,
          query: smartFolders.query,
          position: smartFolders.position,
        })
        .from(smartFolders)
        .where(eq(smartFolders.userId, userId))
        .orderBy(asc(smartFolders.id));
      return { subs, fs, ts, ets, state, smart };
    }

    type Action =
      | {
          kind: 'open' | 'read' | 'unread' | 'star' | 'unstar' | 'save' | 'unsave' | 'keep';
          entries: number[];
        }
      | { kind: 'keepFeed'; sub: number; folder: number | null }
      | { kind: 'markAll'; sub: number }
      | { kind: 'markView'; sub: number }
      | { kind: 'createFolder'; name: string }
      | { kind: 'renameFolder'; folder: number; name: string }
      | { kind: 'deleteFolder'; folder: number }
      | { kind: 'move'; sub: number; folder: number | null }
      | { kind: 'renameSub'; sub: number; name: string | null }
      | { kind: 'unsubscribe' | 'resubscribe'; sub: number }
      | { kind: 'createTag'; name: string }
      | { kind: 'tag'; entry: number; tags: number[] }
      | { kind: 'renameTag'; tag: number; name: string }
      | { kind: 'deleteTag'; tag: number }
      | { kind: 'createSmart'; name: string; query: string }
      | { kind: 'editSmart'; smart: number; name: string | null; query: string | null }
      | { kind: 'deleteSmart'; smart: number };

    const name = fc.constantFrom('Alpha', 'Beta', 'Gamma', 'alpha');
    const smartQuery = fc.constantFrom(
      'rust',
      'is:unread folder:Alpha',
      '"exact words" -go',
      'after:7d sort:relevant',
      'is:unred',
    );
    const idx = fc.nat({ max: 7 });
    const action: fc.Arbitrary<Action> = fc.oneof(
      fc.record({
        kind: fc.constantFrom('open', 'read', 'unread', 'star', 'unstar', 'save', 'unsave', 'keep'),
        entries: fc.array(idx, { minLength: 1, maxLength: 4 }),
      }),
      fc.record({
        kind: fc.constant('keepFeed' as const),
        sub: fc.nat({ max: 1 }),
        folder: fc.option(idx),
      }),
      fc.record({ kind: fc.constant('markAll' as const), sub: fc.nat({ max: 1 }) }),
      fc.record({ kind: fc.constant('markView' as const), sub: fc.nat({ max: 1 }) }),
      fc.record({ kind: fc.constant('createFolder' as const), name }),
      fc.record({ kind: fc.constant('renameFolder' as const), folder: idx, name }),
      fc.record({ kind: fc.constant('deleteFolder' as const), folder: idx }),
      fc.record({
        kind: fc.constant('move' as const),
        sub: fc.nat({ max: 1 }),
        folder: fc.option(idx),
      }),
      fc.record({
        kind: fc.constant('renameSub' as const),
        sub: fc.nat({ max: 1 }),
        name: fc.option(name),
      }),
      fc.record({
        kind: fc.constantFrom('unsubscribe' as const, 'resubscribe' as const),
        sub: fc.nat({ max: 1 }),
      }),
      fc.record({ kind: fc.constant('createTag' as const), name }),
      fc.record({
        kind: fc.constant('tag' as const),
        entry: idx,
        tags: fc.array(idx, { maxLength: 3 }),
      }),
      fc.record({ kind: fc.constant('renameTag' as const), tag: idx, name }),
      fc.record({ kind: fc.constant('deleteTag' as const), tag: idx }),
      fc.record({ kind: fc.constant('createSmart' as const), name, query: smartQuery }),
      fc.record({
        kind: fc.constant('editSmart' as const),
        smart: idx,
        name: fc.option(name),
        query: fc.option(smartQuery),
      }),
      fc.record({ kind: fc.constant('deleteSmart' as const), smart: idx }),
    );

    it('undoing every action returns everything exactly to how it was (property)', async () => {
      await fc.assert(
        fc.property(fc.array(action, { minLength: 1, maxLength: 20 }), async (actions) => {
          ctx = createTestContext(t!.db, Math.floor(Math.random() * 1e9));
          f = factories(ctx);
          const { user, subs, ids } = await reader(2, 4);
          const feedIds = subs.map((s) => s.feedId);
          const entryIds = ids.flat();
          // Some state before the actions, so undo has something to restore to.
          await markRead(ctx, user.id, [entryIds[1]!]);
          await setStarred(ctx, user.id, entryIds[2]!, true);
          const keep = await createFolder(ctx, user.id, { name: 'Keep' });
          await moveSubscription(ctx, user.id, subs[0]!.id, keep.id);
          const keepTag = await createTag(ctx, user.id, 'Keep');
          await setEntryTags(ctx, user.id, entryIds[3]!, [keepTag.id]);
          // Saved long enough ago to be back for another look, so keeping it means something.
          await setSaved(ctx, user.id, [entryIds[0]!, entryIds[3]!], true);
          ctx.clock.advance(4 * 86_400_000);
          const before = await snapshot(user.id);
          const baseline =
            (
              await ctx.db
                .select({ n: sql<number>`count(distinct group_id)::int` })
                .from(userEvents)
                .where(eq(userEvents.userId, user.id))
            )[0]?.n ?? 0;

          const pick = <T>(list: T[], i: number) => list[i % Math.max(list.length, 1)];
          for (const a of actions) {
            const folderIds = (
              await ctx.db
                .select({ id: folders.id })
                .from(folders)
                .where(eq(folders.userId, user.id))
                .orderBy(asc(folders.id))
            ).map((x) => x.id);
            const tagIds = (
              await ctx.db
                .select({ id: tags.id })
                .from(tags)
                .where(eq(tags.userId, user.id))
                .orderBy(asc(tags.id))
            ).map((x) => x.id);
            const live = await ctx.db
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.userId, user.id))
              .orderBy(asc(subscriptions.feedId));
            const subFor = (i: number) => live.find((s) => s.feedId === feedIds[i]);
            const smartIds = (await listSmartFolders(ctx.db, user.id)).map((x) => x.id);
            try {
              switch (a.kind) {
                case 'open':
                  await openEntries(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                  );
                  break;
                case 'keep':
                  await keepSaved(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                  );
                  break;
                case 'keepFeed': {
                  const s = subFor(a.sub);
                  if (s)
                    await keepFeed(
                      ctx,
                      user.id,
                      s.id,
                      a.folder === null ? undefined : (pick(folderIds, a.folder) ?? null),
                    );
                  break;
                }
                case 'read':
                  await markRead(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                  );
                  break;
                case 'unread':
                  await markUnread(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                  );
                  break;
                case 'star':
                case 'unstar':
                  await setStarred(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                    a.kind === 'star',
                  );
                  break;
                case 'save':
                case 'unsave':
                  await setSaved(
                    ctx,
                    user.id,
                    a.entries.map((i) => entryIds[i]!),
                    a.kind === 'save',
                  );
                  break;
                case 'markAll': {
                  const s = subFor(a.sub);
                  if (s) await markAllRead(ctx, user.id, s.id);
                  break;
                }
                case 'markView':
                  await markViewRead(
                    ctx,
                    user.id,
                    q.all(),
                    await newestEntryId(ctx.db, user.id, q.all()),
                  );
                  break;
                case 'createFolder':
                  await createFolder(ctx, user.id, { name: a.name });
                  break;
                case 'renameFolder': {
                  const id = pick(folderIds, a.folder);
                  if (id) await renameFolder(ctx, user.id, id, a.name);
                  break;
                }
                case 'deleteFolder': {
                  const id = pick(folderIds, a.folder);
                  if (id) await deleteFolder(ctx, user.id, id);
                  break;
                }
                case 'move': {
                  const s = subFor(a.sub);
                  if (s)
                    await moveSubscription(
                      ctx,
                      user.id,
                      s.id,
                      a.folder === null ? null : (pick(folderIds, a.folder) ?? null),
                    );
                  break;
                }
                case 'renameSub': {
                  const s = subFor(a.sub);
                  if (s) await renameSubscription(ctx, user.id, s.id, a.name);
                  break;
                }
                case 'unsubscribe': {
                  const s = subFor(a.sub);
                  if (s) await unsubscribe(ctx, user.id, s.id);
                  break;
                }
                case 'resubscribe':
                  if (!subFor(a.sub)) await subscribe(ctx, user.id, { feedId: feedIds[a.sub]! });
                  break;
                case 'createTag':
                  await createTag(ctx, user.id, a.name);
                  break;
                case 'tag':
                  await setEntryTags(ctx, user.id, entryIds[a.entry]!, [
                    ...new Set(a.tags.map((i) => pick(tagIds, i)).filter((x): x is string => !!x)),
                  ]);
                  break;
                case 'renameTag': {
                  const id = pick(tagIds, a.tag);
                  if (id) await renameTag(ctx, user.id, id, a.name);
                  break;
                }
                case 'deleteTag': {
                  const id = pick(tagIds, a.tag);
                  if (id) await deleteTag(ctx, user.id, id);
                  break;
                }
                case 'createSmart':
                  await createSmartFolder(ctx, user.id, { name: a.name, query: a.query });
                  break;
                case 'editSmart': {
                  const id = pick(smartIds, a.smart);
                  if (id) {
                    await updateSmartFolder(ctx, user.id, id, {
                      ...(a.name === null ? {} : { name: a.name }),
                      ...(a.query === null ? {} : { query: a.query }),
                    });
                  }
                  break;
                }
                case 'deleteSmart': {
                  const id = pick(smartIds, a.smart);
                  if (id) await deleteSmartFolder(ctx, user.id, id);
                  break;
                }
              }
            } catch (err) {
              // Refused actions (a name taken, a misspelt search, a quota) change nothing.
              if (!(
                err instanceof DomainError ||
                err instanceof QueryError ||
                err instanceof QuotaExceeded
              ))
                throw err;
            }
          }

          const groups =
            (
              await ctx.db
                .select({ n: sql<number>`count(distinct group_id)::int` })
                .from(userEvents)
                .where(and(eq(userEvents.userId, user.id), sql`source not in ('undo', 'view')`))
            )[0]?.n ?? 0;
          for (let i = 0; i < groups - baseline; i++)
            expect(await undoLast(ctx, user.id)).not.toBeNull();
          expect(await snapshot(user.id)).toEqual(before);
        }),
        { numRuns: 40 },
      );
    }, 600_000);
  });

  it('content hash helper stays stable (guards test data)', () => {
    expect(createHash('sha256').update('x').digest('hex')).toHaveLength(64);
  });
});
