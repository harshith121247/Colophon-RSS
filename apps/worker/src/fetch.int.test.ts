import { QUEUES, JOBS, type FetchJob } from '@colophon/contracts';
import { claimDueFeeds, type ClaimedFeed } from '@colophon/core';
import { feeds, fetchLog, outbox } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { buildUserAgent, createFetcher } from '@colophon/fetcher';
import { allowFixtureServer, fakeResolver } from '@colophon/fetcher/testing';
import { createLogger } from '@colophon/observability';
import { createConcurrencyLimiter, createTokenBuckets } from '@colophon/rate-limit';
import {
  describeIntegration,
  seededRandom,
  startFixtureServer,
  startTestRedis,
  type FixtureServer,
  type TestRedis,
} from '@colophon/testing';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchProcessor } from './processors/bullmq';
import { runFetchJob, type FetchDeps } from './processors/fetch';
import { runMaintenanceJob } from './processors/maintenance';
import { memoryRawPayloadStore } from './storage/raw-payloads';

const logger = createLogger({ service: 'worker-test', level: 'silent' });

describeIntegration('fetch worker', () => {
  let t: MigratedTestDatabase | undefined;
  let redis: TestRedis | undefined;
  let connection: Redis | undefined;
  let server: FixtureServer | undefined;
  let port: string;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;
  let store: ReturnType<typeof memoryRawPayloadStore>;
  let n = 0;

  beforeAll(async () => {
    [t, redis, server] = await Promise.all([
      startMigratedDatabase(),
      startTestRedis(),
      startFixtureServer(),
    ]);
    connection = new Redis(redis.url, { maxRetriesPerRequest: null });
    port = new URL(server.url).port;
  }, 120_000);

  afterAll(async () => {
    connection?.disconnect();
    await Promise.all([t?.stop(), redis?.stop(), server?.close()]);
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 5);
    f = factories(ctx);
    store = memoryRawPayloadStore();
    n += 1;
  });

  /** Each test gets its own Redis key space, so politeness state never leaks between tests. */
  function deps(overrides: Partial<FetchDeps> = {}): FetchDeps {
    const prefix = `${redis!.prefix}t${String(n)}:`;
    return {
      core: ctx,
      logger,
      store,
      random: seededRandom(1),
      leaseSeconds: 1800,
      fetcher: createFetcher({
        clock: ctx.clock,
        userAgent: buildUserAgent('1.0', 'https://example.test/contact'),
        addressPolicy: allowFixtureServer,
        resolver: fakeResolver({ 'a.example.test': ['127.0.0.1'], 'b.other.test': ['127.0.0.1'] }),
      }),
      buckets: createTokenBuckets({ redis: connection!, clock: ctx.clock, prefix }),
      concurrency: createConcurrencyLimiter({ redis: connection!, clock: ctx.clock, prefix }),
      politeness: {
        domain: { capacity: 3, refillPerSecond: 0.2 },
        sharedHost: { capacity: 10, refillPerSecond: 2 },
        perSiteConcurrency: 2,
        holdMs: 60_000,
        busyRetryMs: 2_000,
      },
      ...overrides,
    };
  }

  const url = (host: string, path: string) => `http://${host}:${port}${path}`;

  async function claimFeed(feedUrl: string): Promise<FetchJob> {
    const feed = await f.feed({ url: feedUrl, nextFetchAt: ctx.clock.now(), subscriberCount: 2 });
    const claims = await claimDueFeeds(ctx, { limit: 100, leaseSeconds: 1800 });
    const claim = claims.find((c) => c.feedId === feed.id);
    if (!claim) throw new Error('feed not claimed');
    return jobFrom(claim);
  }

  const jobFrom = (c: ClaimedFeed): FetchJob => ({
    feedId: c.feedId,
    claimToken: c.claimToken,
    fetchUrl: c.fetchUrl,
    etag: c.etag,
    lastModified: c.lastModified,
    bodyHash: c.bodyHash,
    subscriberCount: c.subscriberCount,
  });

  const loadFeed = async (id: number) =>
    (await ctx.db.query.feeds.findFirst({ where: eq(feeds.id, id) }))!;

  describe('fetching', () => {
    it('fetches, stores the raw body, and queues parsing; the next fetch is a 304', async () => {
      const job = await claimFeed(url('a.example.test', '/feeds/basic.xml'));
      expect(await runFetchJob(job, 'job-1', deps())).toEqual({ status: 'recorded', result: 'ok' });

      const feed = await loadFeed(job.feedId);
      expect(feed.etag).not.toBeNull();
      expect(store.keys()).toHaveLength(1);
      expect(store.keys()[0]).toMatch(new RegExp(`^raw/2026-06-01/${String(job.feedId)}/`));
      const queued = await ctx.db.select().from(outbox);
      expect(queued).toHaveLength(1);

      ctx.clock.set(feed.nextFetchAt);
      const [again] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: 1800 });
      expect(again?.etag).toBe(feed.etag);
      expect(await runFetchJob(jobFrom(again!), 'job-2', deps())).toEqual({
        status: 'recorded',
        result: 'not_modified',
      });
      expect(store.keys()).toHaveLength(1);
      expect(await ctx.db.select().from(outbox)).toHaveLength(1);
      const logs = await ctx.db.select().from(fetchLog).where(eq(fetchLog.feedId, job.feedId));
      expect(logs.map((l) => l.result).sort()).toEqual(['not_modified', 'ok']);
    });

    it('records server errors and degrades the feed after repeated failures', async () => {
      const job = await claimFeed(url('a.example.test', '/status/503'));
      let current = job;
      for (let i = 0; i < 3; i++) {
        expect(await runFetchJob(current, `job-${String(i)}`, deps())).toEqual({
          status: 'recorded',
          result: 'error',
          errorClass: 'http_5xx',
        });
        ctx.clock.set((await loadFeed(job.feedId)).nextFetchAt);
        const [next] = await claimDueFeeds(ctx, { limit: 1, leaseSeconds: 1800 });
        if (next) current = jobFrom(next);
      }
      expect(await loadFeed(job.feedId)).toMatchObject({
        healthState: 'degraded',
        consecutiveFailures: 3,
      });
    });

    it('records a feed pointing at cloud metadata as blocked, without connecting', async () => {
      const job = await claimFeed('http://169.254.169.254/latest/meta-data/');
      expect(await runFetchJob(job, 'job-1', deps())).toEqual({
        status: 'recorded',
        result: 'error',
        errorClass: 'blocked_ssrf',
      });
      expect((await loadFeed(job.feedId)).lastErrorClass).toBe('blocked_ssrf');
    });

    it('does nothing for a stale job', async () => {
      const job = await claimFeed(url('a.example.test', '/feeds/basic.xml'));
      const stale = { ...job, claimToken: ctx.ids.uuidv7() };
      expect(await runFetchJob(stale, 'job-1', deps())).toEqual({ status: 'stale' });
      expect(await ctx.db.select().from(fetchLog)).toEqual([]);
    });
  });

  describe('politeness', () => {
    it('defers fetches past a site allowance and keeps their claims alive', async () => {
      const d = deps();
      const jobs = [];
      for (let i = 0; i < 4; i++)
        jobs.push(await claimFeed(url(`f${String(i)}.example.test`, '/no-validators')));
      // All four hosts share the registrable domain example.test (3-token burst).
      const resolver = fakeResolver(
        Object.fromEntries(jobs.map((_, i) => [`f${String(i)}.example.test`, ['127.0.0.1']])),
      );
      d.fetcher = createFetcher({
        clock: ctx.clock,
        userAgent: () => 'test',
        addressPolicy: allowFixtureServer,
        resolver,
      });
      const outcomes = [];
      for (const job of jobs) outcomes.push(await runFetchJob(job, `job-${String(job.feedId)}`, d));
      expect(outcomes.slice(0, 3).map((o) => o.status)).toEqual([
        'recorded',
        'recorded',
        'recorded',
      ]);
      const deferred = outcomes[3];
      expect(deferred).toMatchObject({ status: 'deferred', reason: 'rate' });
      // One token every 5 s, plus up to 25% jitter.
      if (deferred?.status === 'deferred') {
        expect(deferred.delayMs).toBeGreaterThanOrEqual(5000);
        expect(deferred.delayMs).toBeLessThanOrEqual(6250);
      }
      // The deferred feed keeps its claim, so the scheduler will not hand it out again.
      ctx.clock.advance(1800 * 1000 + 10);
      const reclaimed = await claimDueFeeds(ctx, { limit: 10, leaseSeconds: 1800 });
      expect(reclaimed.map((c) => c.feedId)).not.toContain(jobs[3]!.feedId);
      // A different site is unaffected.
      const other = await claimFeed(url('b.other.test', '/no-validators'));
      expect((await runFetchJob(other, 'job-other', d)).status).toBe('recorded');
    });

    it('defers when a site already has its maximum of open fetches', async () => {
      const d = deps();
      await d.concurrency.acquire('example.test', 'someone-else-1', 2, 60_000);
      await d.concurrency.acquire('example.test', 'someone-else-2', 2, 60_000);
      const job = await claimFeed(url('a.example.test', '/feeds/basic.xml'));
      expect(await runFetchJob(job, 'job-1', d)).toMatchObject({
        status: 'deferred',
        reason: 'busy',
      });
      await d.concurrency.release('example.test', 'someone-else-1');
      expect((await runFetchJob(job, 'job-1', d)).status).toBe('recorded');
      expect(await d.concurrency.held('example.test')).toBe(1); // ours was released
    });
  });

  describe('through BullMQ', () => {
    it('processes a queued job end to end, and a deferred job waits in the delayed set', async () => {
      const prefix = `${redis!.prefix}bull${String(n)}`;
      const queue = new Queue(QUEUES.fetch, { connection: connection!, prefix });
      const events = new QueueEvents(QUEUES.fetch, { connection: connection!, prefix });
      const d = deps({
        politeness: { ...deps().politeness, domain: { capacity: 1, refillPerSecond: 0.001 } },
      });
      const worker = new Worker(QUEUES.fetch, fetchProcessor(d), {
        connection: connection!,
        prefix,
      });
      try {
        await events.waitUntilReady();
        const first = await claimFeed(url('a.example.test', '/feeds/basic.xml'));
        const done = await queue.add(JOBS.fetch.feed, first, {
          jobId: `fetch-${String(first.feedId)}-a`,
        });
        expect(await done.waitUntilFinished(events, 10_000)).toEqual({
          status: 'recorded',
          result: 'ok',
        });

        const second = await claimFeed(url('b.example.test', '/feeds/basic.xml'));
        d.fetcher = createFetcher({
          clock: ctx.clock,
          userAgent: () => 'test',
          addressPolicy: allowFixtureServer,
          resolver: fakeResolver({ 'b.example.test': ['127.0.0.1'] }),
        });
        const delayed = await queue.add(JOBS.fetch.feed, second, {
          jobId: `fetch-${String(second.feedId)}-b`,
        });
        await expect
          .poll(async () => queue.getJobState(delayed.id!), { timeout: 10_000 })
          .toBe('delayed');
      } finally {
        await worker.close();
        await events.close();
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });
  });

  describe('maintenance', () => {
    it('prunes raw payloads older than the retention window', async () => {
      await store.put('raw/2026-04-01/1/a.gz', Buffer.from('old'), null);
      await store.put('raw/2026-05-02/1/b.gz', Buffer.from('kept: exactly 30 days'), null);
      await store.put('raw/2026-06-01/1/c.gz', Buffer.from('today'), null);
      const result = await runMaintenanceJob(JOBS.maintenance.pruneRawPayloads, {
        core: ctx,
        store,
        logger,
        rawRetentionDays: 30,
      });
      expect(result).toEqual({ job: 'prune-raw-payloads', deleted: 1, cutoffDay: '2026-05-02' });
      expect(store.keys()).toEqual(['raw/2026-05-02/1/b.gz', 'raw/2026-06-01/1/c.gz']);
    });

    it('counts reading and gives old saved articles a date', async () => {
      const deps = { core: ctx, store, logger, rawRetentionDays: 30 };
      expect(await runMaintenanceJob(JOBS.maintenance.rollUpReading, deps)).toMatchObject({
        job: 'roll-up-reading',
      });
      expect(await runMaintenanceJob(JOBS.maintenance.scheduleOldSaved, deps)).toEqual({
        job: 'schedule-old-saved',
        scheduled: 0,
      });
    });

    it('rejects unknown maintenance jobs', async () => {
      await expect(
        runMaintenanceJob('mystery', { core: ctx, store, logger, rawRetentionDays: 30 }),
      ).rejects.toThrow(/Unknown maintenance job/);
    });
  });
});
