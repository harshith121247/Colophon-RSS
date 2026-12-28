/** Blocking, personal limits, the sign-up cap, and taking one's data along (ADR 0018). */
import { entryTags, feeds, sessions, tags, users } from '@colophon/db';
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
import {
  createFolder,
  exportAccount,
  fetchesInLastHour,
  findFeeds,
  findUsers,
  platformNumbers,
  setSaved,
  setStarred,
  subscribe,
  updateFeedAsAdmin,
  updateUserAsAdmin,
} from './index';

describeIntegration('admin', () => {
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
    await t!.db.execute(sql`truncate ${users}, ${feeds} cascade`);
    ctx = createTestContext(t!.db, 7);
    f = factories(ctx);
  });

  it('finds people by email, and treats % and _ as plain text', async () => {
    await f.user({ email: 'ann_lee@example.test' });
    await f.user({ email: 'annalee@example.test' });
    expect((await findUsers(ctx.db, 'ANN_')).map((u) => u.email)).toEqual(['ann_lee@example.test']);
    expect(await findUsers(ctx.db, '%')).toHaveLength(0);
    expect(await findUsers(ctx.db, '')).toHaveLength(2);
  });

  it('never blocks an admin, and blocking ends every session', async () => {
    const boss = await f.user({ isAdmin: true });
    const user = await f.user();
    await ctx.db.insert(sessions).values({
      id: 'x'.repeat(64),
      userId: user.id,
      createdAt: ctx.clock.now(),
      lastSeenAt: ctx.clock.now(),
      expiresAt: new Date(ctx.clock.nowMs() + 1e6),
    });
    await expect(updateUserAsAdmin(ctx, boss.id, boss.id, { blocked: true })).rejects.toThrow(
      'can’t be blocked',
    );
    const blocked = await updateUserAsAdmin(ctx, boss.id, user.id, { blocked: true });
    expect(blocked.blockedAt).toEqual(ctx.clock.now());
    expect(await ctx.db.select().from(sessions)).toHaveLength(0);
    const free = await updateUserAsAdmin(ctx, boss.id, user.id, { blocked: false });
    expect(free.blockedAt).toBeNull();
    await expect(
      updateUserAsAdmin(ctx, boss.id, ctx.ids.uuidv7(), { blocked: true }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a personal feed limit wins over the usual one, up and down', async () => {
    const limited = { ...ctx, limits: { maxSubscriptions: 1 } };
    const user = await f.user();
    const [a, b, c] = [await f.feed(), await f.feed(), await f.feed()];
    await subscribe(limited, user.id, { feedId: a.id });
    await expect(subscribe(limited, user.id, { feedId: b.id })).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await updateUserAsAdmin(limited, user.id, user.id, { maxSubscriptions: 2 });
    await subscribe(limited, user.id, { feedId: b.id });
    await expect(subscribe(limited, user.id, { feedId: c.id })).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    // Back to the usual one: what is followed already stays.
    const usual = await updateUserAsAdmin(limited, user.id, user.id, { maxSubscriptions: null });
    expect(usual).toMatchObject({ maxSubscriptions: null, feeds: 2 });
  });

  it('lists feeds in trouble, and can restart or stop one', async () => {
    const user = await f.user();
    await f.feed({ title: 'Fine' });
    const bad = await f.feed({ title: 'Broken', healthState: 'dead', consecutiveFailures: 12 });
    await subscribe(ctx, user.id, { feedId: bad.id });
    expect(await findFeeds(ctx.db, '')).toMatchObject([{ title: 'Broken', followers: 1 }]);
    await updateFeedAsAdmin(ctx, bad.id, 'retry');
    const [row] = await ctx.db.select().from(feeds).where(eq(feeds.id, bad.id));
    expect(row).toMatchObject({
      healthState: 'active',
      consecutiveFailures: 0,
      nextFetchAt: ctx.clock.now(),
    });
    await updateFeedAsAdmin(ctx, bad.id, 'stop');
    expect(await findFeeds(ctx.db, 'brok')).toMatchObject([{ health: 'dead' }]);
    await expect(updateFeedAsAdmin(ctx, 999_999_999, 'retry')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await platformNumbers(ctx)).toMatchObject({
      accounts: { total: 1, confirmed: 0, blocked: 0 },
      feeds: { total: 2, active: 1, dead: 1 },
    });
    expect(await fetchesInLastHour(ctx)).toEqual({ total: 0, failed: 0 });
  });

  it('exports everything of one reader and nothing of another', async () => {
    const [ann, bob] = [await f.user({ displayName: 'Ann' }), await f.user()];
    const feed = await f.feed({ title: 'Blog' });
    const secret = await f.feed({ title: 'Bob’s own' });
    const posts = await f.entries(feed.id, 4);
    const [starred, saved, tagged, plain] = posts;
    const folder = await createFolder(ctx, ann.id, { name: 'News' });
    await subscribe(ctx, ann.id, { feedId: feed.id, folderId: folder.id });
    await subscribe(ctx, bob.id, { feedId: secret.id });
    await subscribe(ctx, bob.id, { feedId: feed.id });
    await setStarred(ctx, ann.id, [starred!.id], true);
    await setSaved(ctx, ann.id, [saved!.id], true);
    await setStarred(ctx, bob.id, [plain!.id], true);
    const tag = ctx.ids.uuidv7();
    await ctx.db.insert(tags).values({ id: tag, userId: ann.id, name: 'later' });
    await ctx.db.insert(entryTags).values({ entryId: tagged!.id, tagId: tag, userId: ann.id });

    const mine = await exportAccount(ctx, ann.id);
    expect(mine.account).toMatchObject({ email: ann.email, name: 'Ann' });
    expect(mine.account).not.toHaveProperty('passwordHash');
    expect(mine.feeds).toMatchObject([{ title: 'Blog', url: feed.url, folder: 'News' }]);
    expect(mine.folders).toEqual(['News']);
    expect(mine.articles).toMatchObject([
      { title: tagged!.title, starredAt: null, tags: ['later'] },
      { title: saved!.title, savedAt: '2026-06-01T12:00:00Z', tags: [] },
      { title: starred!.title, starredAt: '2026-06-01T12:00:00Z' },
    ]);
    expect(JSON.stringify(mine)).not.toContain('Bob');
    expect(JSON.stringify(mine)).not.toContain(plain!.title);
  });
});
