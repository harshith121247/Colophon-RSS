/** Saved articles that return, and which feeds are really read (Phase 9, ADR 0017). */
import { entryUserState, subscriptions, users } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { q } from '@colophon/query-lang';
import { describeIntegration, seededRandom } from '@colophon/testing';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFolder,
  getAllUnreadCounts,
  getEntry,
  keepFeed,
  keepSaved,
  listEntries,
  markAllRead,
  markRead,
  openEntries,
  peekUndo,
  readingByFeed,
  rollUpReading,
  scheduleOldSaved,
  setSaved,
  setStarred,
  subscribe,
  undoLast,
} from './index';

const DAY = 86_400_000;

describeIntegration('engagement', () => {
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

  async function reader(n = 3) {
    const user = await f.user();
    const feed = await f.feed();
    const posts = await f.entries(feed.id, n);
    const sub = await subscribe(ctx, user.id, { feedId: feed.id });
    return { user, feed, sub, ids: posts.map((p) => p.id) };
  }
  const prefer = (userId: string, returning: string) =>
    ctx.db.update(users).set({ preferences: { returning } }).where(eq(users.id, userId));

  describe('saved articles that come back', () => {
    const due = async (userId: string) => {
      const page = await listEntries(ctx.db, userId, {
        query: q.state('due'),
        limit: 50,
        now: ctx.clock.now(),
      });
      const counts = await getAllUnreadCounts(ctx, userId);
      expect(counts.due).toBe(page.items.length);
      return page.items.map((i) => i.id);
    };

    it('returns after 3 days, a week and 3 weeks, then stays in Saved for good', async () => {
      const { user, ids } = await reader();
      const id = ids[0]!;
      await setSaved(ctx, user.id, id, true);
      for (const [times, days] of [3, 7, 21].entries()) {
        ctx.clock.advance(days * DAY - 1000);
        expect(await due(user.id)).toEqual([]);
        // Not due yet: keeping it changes nothing.
        expect((await keepSaved(ctx, user.id, [id])).changed).toBe(0);
        ctx.clock.advance(1000);
        expect(await due(user.id)).toEqual([id]);
        expect(await getEntry(ctx.db, user.id, id)).toMatchObject({ timesBack: times });
        expect((await keepSaved(ctx, user.id, [id])).changed).toBe(1);
      }
      ctx.clock.advance(400 * DAY);
      expect(await due(user.id)).toEqual([]);
      expect(await scheduleOldSaved(ctx)).toBe(0);
      expect(await getEntry(ctx.db, user.id, id)).toMatchObject({ saved: true, timesBack: 3 });
    });

    it('opening one counts as another look, and one undo takes back all of it', async () => {
      const { user, ids } = await reader();
      await setSaved(ctx, user.id, ids[0]!, true);
      ctx.clock.advance(3 * DAY);
      await openEntries(ctx, user.id, [ids[0]!]);
      expect(await due(user.id)).toEqual([]);
      await undoLast(ctx, user.id);
      expect(await due(user.id)).toEqual([ids[0]!]);
      expect(await getEntry(ctx.db, user.id, ids[0]!)).toMatchObject({ read: false });
    });

    it('letting one go ends it, and undo brings back the date it had', async () => {
      const { user, ids } = await reader();
      await setSaved(ctx, user.id, ids[0]!, true);
      ctx.clock.advance(3 * DAY);
      await keepSaved(ctx, user.id, [ids[0]!]);
      const before = await getEntry(ctx.db, user.id, ids[0]!);
      await setSaved(ctx, user.id, ids[0]!, false);
      expect(
        await ctx.db.select().from(entryUserState).where(eq(entryUserState.userId, user.id)),
      ).toEqual([]);
      await undoLast(ctx, user.id);
      expect(await getEntry(ctx.db, user.id, ids[0]!)).toEqual(before);
    });

    it('follows the pace the reader chose, or never', async () => {
      const { user, ids } = await reader();
      await prefer(user.id, 'sooner');
      await setSaved(ctx, user.id, ids[0]!, true);
      await prefer(user.id, 'never');
      await setSaved(ctx, user.id, ids[1]!, true);
      ctx.clock.advance(DAY);
      expect(await due(user.id)).toEqual([ids[0]!]);
      await scheduleOldSaved(ctx);
      ctx.clock.advance(100 * DAY);
      expect(await due(user.id)).toEqual([ids[0]!]);
      // Turned on again: what was saved meanwhile gets its turn.
      await prefer(user.id, 'usual');
      await scheduleOldSaved(ctx);
      ctx.clock.advance(DAY);
      expect((await due(user.id)).sort()).toEqual([ids[0]!, ids[1]!].sort());
    });

    it('brings back long-saved articles a few a day, the latest first', async () => {
      const { user, ids } = await reader(7);
      for (const id of ids) {
        await setSaved(ctx, user.id, id, true);
        ctx.clock.advance(1000);
      }
      await ctx.db
        .update(entryUserState)
        .set({ resurfaceAt: null })
        .where(eq(entryUserState.userId, user.id));
      await scheduleOldSaved(ctx);
      expect(await due(user.id)).toEqual([]);
      ctx.clock.advance(DAY);
      expect(await due(user.id)).toEqual(ids.slice(4).reverse());
      ctx.clock.advance(DAY);
      expect(await due(user.id)).toHaveLength(6);
      ctx.clock.advance(DAY);
      expect(await due(user.id)).toHaveLength(7);
    });

    it('never shows or changes another reader’s', async () => {
      const a = await reader();
      const b = await f.user();
      await setSaved(ctx, a.user.id, a.ids[0]!, true);
      ctx.clock.advance(3 * DAY);
      expect(await due(b.id)).toEqual([]);
      await expect(keepSaved(ctx, b.id, [a.ids[0]!])).rejects.toMatchObject({ code: 'not_found' });
      expect(await due(a.user.id)).toHaveLength(1);
    });
  });

  describe('reading numbers', () => {
    const numbers = async (userId: string, subscriptionId: string) =>
      (await readingByFeed(ctx, userId)).feeds.find((x) => x.subscriptionId === subscriptionId);

    it('counts articles really opened, once each, and not ones only marked as read', async () => {
      const { user, feed, sub } = await reader(0);
      const ids = (await f.entries(feed.id, 6, () => ({ ingestedAt: ctx.clock.now() }))).map(
        (e) => e.id,
      );
      await openEntries(ctx, user.id, [ids[0]!]);
      ctx.clock.advance(60_000);
      await openEntries(ctx, user.id, [ids[0]!]);
      const last = ctx.clock.now();
      await markRead(ctx, user.id, [ids[1]!]);
      await markAllRead(ctx, user.id, sub.id);
      // Read already, and still an opening.
      await openEntries(ctx, user.id, [ids[2]!]);
      await setStarred(ctx, user.id, ids[3]!, true);
      await rollUpReading(ctx);
      expect(await numbers(user.id, sub.id)).toMatchObject({
        received: 6,
        opened: 2,
        starred: 1,
        lastOpenedAt: last,
      });
      // Looking at an article is no action: undo goes past it.
      expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Star an article' });

      // Three months on, the numbers start over but the last time is remembered.
      ctx.clock.advance(91 * DAY);
      await rollUpReading(ctx);
      expect(await numbers(user.id, sub.id)).toMatchObject({
        received: 0,
        opened: 0,
        lastOpenedAt: last,
      });
    });

    it('agrees with a plain recount of a long, random history', async () => {
      const random = seededRandom(7);
      const pick = <T>(list: T[]) => list[Math.floor(random.next() * list.length)]!;
      const readers = [await f.user(), await f.user(), await f.user()];
      const feeds = [await f.feed(), await f.feed(), await f.feed()];
      const subs: { user: string; feed: number; id: string; at: number }[] = [];
      const posts: { id: number; feed: number; at: number }[] = [];
      const opens: { sub: string; entry: number; at: number }[] = [];
      for (let day = 0; day < 130; day += 1) {
        ctx.clock.advance(DAY);
        const user = pick(readers).id;
        const feed = pick(feeds).id;
        const sub = subs.find((s) => s.user === user && s.feed === feed);
        if (!sub && random.next() < 0.4) {
          const made = await subscribe(ctx, user, { feedId: feed });
          subs.push({ user, feed, id: made.id, at: ctx.clock.nowMs() });
        }
        const at = pick(feeds).id;
        const [post] = await f.entries(at, 1, () => ({ ingestedAt: ctx.clock.now() }));
        posts.push({ id: post!.id, feed: at, at: ctx.clock.nowMs() });
        const known = posts.filter((p) => p.feed === feed);
        if (sub && known.length > 0) {
          const entry = pick(known).id;
          await openEntries(ctx, user, [entry]);
          opens.push({ sub: sub.id, entry, at: ctx.clock.nowMs() });
        }
      }
      await rollUpReading(ctx);
      const since = ctx.clock.nowMs() - 90 * DAY;
      expect(subs.length).toBeGreaterThan(5);
      for (const sub of subs) {
        const mine = opens.filter((o) => o.sub === sub.id);
        expect(await numbers(sub.user, sub.id)).toMatchObject({
          received: posts.filter((p) => p.feed === sub.feed && p.at >= Math.max(since, sub.at))
            .length,
          opened: new Set(mine.filter((o) => o.at >= since).map((o) => o.entry)).size,
        });
      }
    });

    it('suggests a feed never opened, until it is kept; undo suggests it again', async () => {
      const quiet = await reader(0);
      const { user } = quiet;
      const liked = await f.feed();
      const other = await subscribe(ctx, user.id, { feedId: liked.id });
      ctx.clock.advance(31 * DAY);
      const now = () => ({ ingestedAt: ctx.clock.now() });
      await f.entries(quiet.feed.id, 12, now);
      const read = await f.entries(liked.id, 12, now);
      const reason = async (id: string) => (await numbers(user.id, id))?.reason;

      // Nothing opened anywhere: they were away, which says nothing about one feed.
      await rollUpReading(ctx);
      expect(await reason(quiet.sub.id)).toBeNull();
      await openEntries(
        ctx,
        user.id,
        read.slice(0, 5).map((e) => e.id),
      );
      await rollUpReading(ctx);
      expect(await reason(quiet.sub.id)).toBe('never');
      expect(await reason(other.id)).toBeNull();

      const folder = await createFolder(ctx, user.id, { name: 'Later' });
      await keepFeed(ctx, user.id, quiet.sub.id, folder.id);
      const where = async () =>
        (await ctx.db.select().from(subscriptions).where(eq(subscriptions.id, quiet.sub.id)))[0]
          ?.folderId;
      expect([await reason(quiet.sub.id), await where()]).toEqual([null, folder.id]);
      await undoLast(ctx, user.id);
      expect([await reason(quiet.sub.id), await where()]).toEqual(['never', null]);

      const stranger = await f.user();
      await expect(keepFeed(ctx, stranger.id, quiet.sub.id)).rejects.toMatchObject({
        code: 'not_found',
      });
      expect((await readingByFeed(ctx, stranger.id)).feeds).toEqual([]);
    });

    it('counts 500 readers with 100 feeds each in one pass', async () => {
      // Own database: the size matters here, and other tests shouldn't pay for it.
      const big = await startMigratedDatabase();
      try {
        const at = createTestContext(big.db, 1);
        const now = at.clock.now().toISOString();
        await big.db.execute(sql`
          insert into users (id, email, password_hash)
          select gen_random_uuid(), 'u' || g || '@example.test', 'x' from generate_series(1, 500) g`);
        await big.db.execute(
          sql`insert into feeds (url) select 'https://f' || g || '.test' from generate_series(1, 5000) g`,
        );
        await big.db.execute(sql`
          insert into subscriptions (id, user_id, feed_id, created_at)
          select gen_random_uuid(), u.id, f.id, ${now}::timestamptz - interval '200 days'
          from (select id, row_number() over () as n from users) u
          join (select id, row_number() over (order by id) as n from feeds) f on f.n % 50 = u.n % 50`);
        await big.db.execute(sql`
          insert into entries (feed_id, identity_key, title, content_hash, sanitizer_version, ingested_at, updated_at)
          select f.id, g::text, 'Post', 'x', 1, ${now}::timestamptz - make_interval(hours => g * 20), ${now}::timestamptz
          from feeds f, generate_series(1, 150) g`);
        await big.db.execute(sql`
          insert into user_events (user_id, group_id, type, payload, source, occurred_at)
          select s.user_id, gen_random_uuid(), 'entry.opened',
            jsonb_build_object('entryId', g, 'subscriptionId', s.id), 'view',
            ${now}::timestamptz - make_interval(days => g)
          from subscriptions s, generate_series(1, 10) g`);
        await big.db.execute(sql`analyze`);
        const started = performance.now();
        expect(await rollUpReading(at)).toBe(50_000);
        console.log(
          `[perf] reading numbers: 50,000 subscriptions, 750,000 articles, 500,000 openings in ${String(Math.round(performance.now() - started))} ms`,
        );
        const { rows } = await big.db.execute<{ received: number; opened: number }>(
          sql`select distinct received, opened from subscription_stats`,
        );
        expect(rows).toEqual([{ received: 108, opened: 10 }]);
      } finally {
        await big.stop();
      }
    }, 180_000);
  });

  it('keeps the state table sparse', async () => {
    const { user, ids } = await reader();
    await openEntries(ctx, user.id, [ids[0]!]);
    await undoLast(ctx, user.id);
    const rows = await ctx.db
      .select()
      .from(entryUserState)
      .where(and(eq(entryUserState.userId, user.id)));
    expect(rows).toEqual([]);
  });
});
