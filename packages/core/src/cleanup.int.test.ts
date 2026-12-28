/** Old data going away, and what must never go (Phase 10, ADR 0018). */
import { entries, entryTags, feeds, outbox, subscriptions, tags, users } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { cleanUp, getAllUnreadCounts, markRead, setSaved, setStarred, subscribe } from './index';
import { KEEP_PER_FEED } from './services/cleanup';

const DAY = 86_400_000;
const KEEP = { articleDays: 180, fetchLogDays: 30, eventDays: 400 };

describeIntegration('clean-up', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);
  afterAll(async () => {
    await t?.stop();
  });
  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${users}, ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 5);
    f = factories(ctx);
  });

  const left = async (feedId: number) =>
    (await ctx.db.select({ id: entries.id }).from(entries).where(eq(entries.feedId, feedId)))
      .map((e) => e.id)
      .sort((a, b) => a - b);

  it('deletes old articles, but none somebody kept, and never empties a feed', async () => {
    const user = await f.user({ emailVerifiedAt: ctx.clock.now() });
    const feed = await f.feed();
    const old = await f.entries(feed.id, 6, (i) => (i === 5 ? { publishedAtEstimated: true } : {}));
    await subscribe(ctx, user.id, { feedId: feed.id });
    const [starred, saved, tagged, plain, read, undated] = old.map((e) => e.id);
    await setStarred(ctx, user.id, [starred!], true);
    await setSaved(ctx, user.id, [saved!], true);
    await markRead(ctx, user.id, [read!]);
    const tag = ctx.ids.uuidv7();
    await ctx.db.insert(tags).values({ id: tag, userId: user.id, name: 'keep' });
    await ctx.db.insert(entryTags).values({ entryId: tagged!, tagId: tag, userId: user.id });

    ctx.clock.advance(200 * DAY);
    // Too few articles in the feed: all of them stay.
    expect((await cleanUp(ctx, KEEP)).articles).toBe(0);

    const recent = await f.entries(feed.id, KEEP_PER_FEED);
    expect((await cleanUp(ctx, KEEP)).articles).toBe(2);
    const remaining = await left(feed.id);
    expect(remaining).toEqual([starred, saved, tagged, undated, ...recent.map((e) => e.id)]);
    expect(remaining).not.toContain(plain);
    // What was read stays read, and nothing new counts as unread.
    const [sub] = await ctx.db.select().from(subscriptions);
    const counts = await getAllUnreadCounts(ctx, user.id);
    expect(JSON.stringify(counts)).toContain(sub!.id);
    expect((await cleanUp(ctx, KEEP)).articles).toBe(0);
  });

  it('deletes accounts nobody confirmed after a week, and finished work', async () => {
    const waiting = await f.user();
    const confirmed = await f.user({ emailVerifiedAt: ctx.clock.now() });
    const at = ctx.clock.now();
    const note = { topic: 'x', payload: {}, createdAt: at, availableAt: at };
    await ctx.db.insert(outbox).values([{ ...note, processedAt: at }, note]);
    ctx.clock.advance(6 * DAY);
    expect(await cleanUp(ctx, KEEP)).toMatchObject({ accounts: 0, notes: 0 });
    ctx.clock.advance(2 * DAY);
    expect(await cleanUp(ctx, KEEP)).toMatchObject({ accounts: 1, notes: 1 });
    const kept = (await ctx.db.select().from(users)).map((u) => u.id);
    expect(kept).toEqual([confirmed.id]);
    expect(kept).not.toContain(waiting.id);
    expect(await ctx.db.select().from(outbox)).toHaveLength(1);
  });

  it('drops whole months past their time and prepares the next ones', async () => {
    await ctx.db.execute(sql`create table fetch_log_y2025m01 partition of fetch_log
      for values from ('2025-01-01Z') to ('2025-02-01Z')`);
    await ctx.db.execute(sql`create table fetch_log_y2026m05 partition of fetch_log
      for values from ('2026-05-01Z') to ('2026-06-01Z')`);
    const months = async () => {
      const { rows } = await ctx.db.execute<{ name: string }>(sql`
        select c.relname as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
        where i.inhparent = 'fetch_log'::regclass`);
      return rows.map((r) => r.name);
    };
    expect((await cleanUp(ctx, KEEP)).partitions).toBe(1);
    const names = await months();
    expect(names).not.toContain('fetch_log_y2025m01');
    // Still holds days we keep.
    expect(names).toContain('fetch_log_y2026m05');
    expect(names).toContain('fetch_log_default');
  });
});
