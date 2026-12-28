import {
  feedHealthTransitions,
  feeds,
  fetchLog,
  outbox,
  sessions,
  subscriptions,
} from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { describeIntegration, seededRandom } from '@colophon/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FEED_FETCHED_TOPIC,
  claimDueFeeds,
  extendClaim,
  isClaimCurrent,
  recordFetchResult,
  refreshFeedAudience,
  type ClaimedFeed,
  type FetchReport,
} from './polling';
import type { FetchOutcome } from './schedule';

const LEASE = 30 * 60;
const random = seededRandom(7);

describeIntegration('feed polling', () => {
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
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 42);
    f = factories(ctx);
  });

  /** A feed due now (factories default to the database clock otherwise). */
  const dueFeed = (overrides: Parameters<typeof f.feed>[0] = {}) =>
    f.feed({ nextFetchAt: ctx.clock.now(), ...overrides });

  const report = (
    claim: ClaimedFeed,
    outcome: FetchOutcome,
    extra: Partial<FetchReport> = {},
  ): FetchReport => ({
    feedId: claim.feedId,
    claimToken: claim.claimToken,
    outcome,
    statusCode: outcome.kind === 'error' ? outcome.status : 200,
    durationMs: 120,
    etag: null,
    lastModified: null,
    ...extra,
  });

  const unchanged: FetchOutcome = {
    kind: 'unchanged',
    cacheMaxAgeMs: null,
    retryAfterMs: null,
    redirects: [],
  };
  const changed: FetchOutcome = {
    kind: 'changed',
    cacheMaxAgeMs: null,
    retryAfterMs: null,
    redirects: [],
  };
  const failed = (status = 503, errorClass = 'http_5xx'): FetchOutcome => ({
    kind: 'error',
    errorClass,
    status,
    retryAfterMs: null,
    redirects: [],
  });

  const load = async (id: number) => {
    const row = await ctx.db.query.feeds.findFirst({ where: eq(feeds.id, id) });
    if (!row) throw new Error('feed missing');
    return row;
  };

  describe('claiming', () => {
    it('claims only due, living feeds, oldest first, and hides them for the lease', async () => {
      const older = await dueFeed({ nextFetchAt: new Date(ctx.clock.nowMs() - 60_000) });
      const due = await dueFeed();
      await f.feed({ nextFetchAt: new Date(ctx.clock.nowMs() + 60_000) }); // not yet due
      await dueFeed({ healthState: 'dead' });

      const claimed = await claimDueFeeds(ctx, { limit: 10, leaseSeconds: LEASE });
      expect(claimed.map((c) => c.feedId)).toEqual([older.id, due.id]);
      expect(new Set(claimed.map((c) => c.claimToken)).size).toBe(2);
      expect(await claimDueFeeds(ctx, { limit: 10, leaseSeconds: LEASE })).toEqual([]);
      expect((await load(due.id)).nextFetchAt.getTime()).toBe(ctx.clock.nowMs() + LEASE * 1000);
    });

    it('fetches the confirmed redirect target and passes validators along', async () => {
      const feed = await dueFeed({
        canonicalUrl: 'https://moved.example/feed',
        etag: '"v1"',
        bodyHash: 'abc',
      });
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      expect(claim).toMatchObject({
        feedId: feed.id,
        fetchUrl: 'https://moved.example/feed',
        etag: '"v1"',
        bodyHash: 'abc',
      });
    });

    it('never gives the same feed to two schedulers claiming at once', async () => {
      for (let i = 0; i < 60; i++) await dueFeed();
      const results = await Promise.all(
        [1, 2, 3, 4].map(() => claimDueFeeds(ctx, { limit: 20, leaseSeconds: LEASE })),
      );
      const ids = results.flat().map((c) => c.feedId);
      expect(ids).toHaveLength(60);
      expect(new Set(ids).size).toBe(60);
    });

    it('reclaims a feed whose worker vanished once the lease expires', async () => {
      await dueFeed();
      const [first] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      ctx.clock.advance(LEASE * 1000 + 1);
      const [second] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      expect(second?.feedId).toBe(first?.feedId);
      expect(second?.claimToken).not.toBe(first?.claimToken);
      // The vanished worker's late report is ignored.
      expect(await recordFetchResult(ctx, report(first!, changed), random)).toEqual({
        status: 'stale',
      });
      expect(await isClaimCurrent(ctx, first!)).toBe(false);
      expect(await isClaimCurrent(ctx, second!)).toBe(true);
    });

    it('extends a lease for a job waiting on politeness, only for the current claim', async () => {
      await dueFeed();
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      const later = ctx.clock.nowMs() + 2 * LEASE * 1000;
      expect(await extendClaim(ctx, { ...claim!, untilMs: later })).toBe(true);
      ctx.clock.advance(LEASE * 1000 + 1);
      expect(await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE })).toEqual([]);
      expect(
        await extendClaim(ctx, { ...claim!, claimToken: ctx.ids.uuidv7(), untilMs: later }),
      ).toBe(false);
    });
  });

  describe('recording results', () => {
    it('records new content: schedule, validators, fetch log, and an outbox row for parsing', async () => {
      const feed = await dueFeed();
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      const content = {
        bodyHash: 'hash-1',
        rawObjectKey: 'raw/2026-06-01/1.xml',
        contentType: 'application/rss+xml',
        finalUrl: 'https://feed.example/rss',
        bytes: 2048,
      };
      const result = await recordFetchResult(
        ctx,
        report(claim!, changed, {
          content,
          etag: '"e1"',
          lastModified: 'Mon, 01 Jun 2026 00:00:00 GMT',
        }),
        random,
      );
      expect(result.status).toBe('recorded');

      const row = await load(feed.id);
      expect(row).toMatchObject({
        bodyHash: 'hash-1',
        etag: '"e1"',
        healthState: 'active',
        consecutiveFailures: 0,
        claimToken: null,
        claimedUntil: null,
      });
      expect(row.lastSuccessAt?.getTime()).toBe(ctx.clock.nowMs());
      expect(row.nextFetchAt.getTime()).toBeGreaterThan(ctx.clock.nowMs());

      const logs = await ctx.db.select().from(fetchLog).where(eq(fetchLog.feedId, feed.id));
      expect(logs).toMatchObject([
        { result: 'ok', statusCode: 200, bytes: 2048, rawObjectKey: content.rawObjectKey },
      ]);
      const queued = await ctx.db.select().from(outbox).where(eq(outbox.topic, FEED_FETCHED_TOPIC));
      expect(queued.map((o) => o.payload)).toEqual([
        expect.objectContaining({
          feedId: feed.id,
          rawObjectKey: content.rawObjectKey,
          bodyHash: 'hash-1',
        }),
      ]);
    });

    it('records "not modified" without queueing parsing work', async () => {
      const feed = await dueFeed({ etag: '"old"' });
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      await recordFetchResult(ctx, report(claim!, unchanged, { statusCode: 304 }), random);
      expect((await load(feed.id)).etag).toBe('"old"');
      expect(await ctx.db.select().from(fetchLog)).toMatchObject([
        { result: 'not_modified', statusCode: 304 },
      ]);
      expect(await ctx.db.select().from(outbox)).toEqual([]);
    });

    it('logs health transitions as failures accumulate and on recovery', async () => {
      const feed = await dueFeed();
      for (let i = 0; i < 3; i++) {
        const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
        await recordFetchResult(ctx, report(claim!, failed()), random);
        ctx.clock.set((await load(feed.id)).nextFetchAt);
      }
      expect(await load(feed.id)).toMatchObject({
        healthState: 'degraded',
        consecutiveFailures: 3,
        lastErrorClass: 'http_5xx',
      });
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      await recordFetchResult(ctx, report(claim!, unchanged), random);
      const transitions = await ctx.db
        .select()
        .from(feedHealthTransitions)
        .where(eq(feedHealthTransitions.feedId, feed.id))
        .orderBy(feedHealthTransitions.occurredAt);
      expect(transitions.map((tr) => [tr.fromState, tr.toState, tr.reason])).toEqual([
        ['active', 'degraded', 'http_5xx (503)'],
        ['degraded', 'active', 'Fetched successfully'],
      ]);
    });

    it('stops polling a feed that is gone (410)', async () => {
      const feed = await dueFeed();
      const [claim] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: LEASE });
      await recordFetchResult(ctx, report(claim!, failed(410, 'http_4xx')), random);
      expect((await load(feed.id)).healthState).toBe('dead');
      ctx.clock.advance(365 * 24 * 3600 * 1000);
      expect(await claimDueFeeds(ctx, { limit: 10, leaseSeconds: LEASE })).toEqual([]);
    });
  });

  describe('audience', () => {
    it('counts subscribers and the latest reader activity per feed', async () => {
      const busy = await f.feed();
      const orphan = await f.feed({ subscriberCount: 9 });
      const reader = await f.user();
      const other = await f.user();
      for (const user of [reader, other]) {
        await ctx.db.insert(subscriptions).values({
          id: ctx.ids.uuidv7(),
          userId: user.id,
          feedId: busy.id,
          createdAt: ctx.clock.now(),
          updatedAt: ctx.clock.now(),
        });
      }
      const seen = new Date(ctx.clock.nowMs() - 3600_000);
      await ctx.db.insert(sessions).values({
        id: 'session-hash',
        userId: reader.id,
        expiresAt: new Date(ctx.clock.nowMs() + 86_400_000),
        lastSeenAt: seen,
      });

      expect(await refreshFeedAudience(ctx)).toBe(2);
      expect(await load(busy.id)).toMatchObject({ subscriberCount: 2, readersActiveAt: seen });
      expect(await load(orphan.id)).toMatchObject({ subscriberCount: 0, readersActiveAt: null });
      expect(await refreshFeedAudience(ctx)).toBe(0); // nothing changed, nothing written
    });
  });

  describe('fairness under fake time', () => {
    it('fetches every feed within its interval over a simulated day, with no starvation', async () => {
      const count = 300;
      for (let i = 0; i < count; i++) {
        await dueFeed({
          nextFetchAt: new Date(ctx.clock.nowMs() + i * 1000),
          subscriberCount: 1,
          readersActiveAt: ctx.clock.now(),
        });
      }
      const start = ctx.clock.nowMs();
      const lastFetch = new Map<number, number>();
      let worstLateMs = 0;
      const rng = seededRandom(3);
      // One scheduler tick per simulated minute; each claimed feed reports at once.
      while (ctx.clock.nowMs() - start < 24 * 3600 * 1000) {
        const before = await ctx.db
          .select({ id: feeds.id, nextFetchAt: feeds.nextFetchAt })
          .from(feeds)
          .where(sql`${feeds.nextFetchAt} <= ${ctx.clock.now()}`);
        const dueAt = new Map(before.map((r) => [r.id, r.nextFetchAt.getTime()]));
        const claims = await claimDueFeeds(ctx, { limit: 500, leaseSeconds: LEASE });
        for (const claim of claims) {
          worstLateMs = Math.max(
            worstLateMs,
            ctx.clock.nowMs() - (dueAt.get(claim.feedId) ?? ctx.clock.nowMs()),
          );
          lastFetch.set(claim.feedId, ctx.clock.nowMs());
          const outcome = rng.next() < 0.3 ? changed : unchanged;
          await recordFetchResult(ctx, report(claim, outcome), random);
        }
        ctx.clock.advance(60_000);
      }
      expect(lastFetch.size).toBe(count); // nobody starved
      expect(worstLateMs).toBeLessThanOrEqual(60_000); // never later than one tick
      for (const at of lastFetch.values()) {
        // Every feed was fetched within the last 24 h + jitter of the simulated day.
        expect(ctx.clock.nowMs() - at).toBeLessThanOrEqual(24 * 3600 * 1000 * 1.1);
      }
    }, 120_000);
  });
});
