import { JOBS, QUEUES, fetchJobSchema } from '@colophon/contracts';
import { FEED_FETCHED_TOPIC } from '@colophon/core';
import { feeds, outbox } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { Counter, Gauge, Registry, createLogger } from '@colophon/observability';
import { describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Queue } from 'bullmq';
import { isNull, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { bullmqEnqueuer } from './enqueuer';
import {
  runSchedulerTick,
  type FetchJobToEnqueue,
  type ProcessJobToEnqueue,
  type TickDeps,
} from './tick';
import { contentRoute, extractRoute } from './routes';

const logger = createLogger({ service: 'scheduler-test', level: 'silent' });

describeIntegration('scheduler tick', () => {
  let t: MigratedTestDatabase | undefined;
  let redis: TestRedis | undefined;
  let connection: Redis | undefined;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;

  beforeAll(async () => {
    [t, redis] = await Promise.all([startMigratedDatabase(), startTestRedis()]);
    connection = new Redis(redis.url, { maxRetriesPerRequest: null });
  }, 120_000);

  afterAll(async () => {
    connection?.disconnect();
    await Promise.all([t?.stop(), redis?.stop()]);
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds} cascade`);
    ctx = createTestContext(t!.db, 9);
    f = factories(ctx);
  });

  function deps(enqueued: FetchJobToEnqueue[][], overrides: Partial<TickDeps> = {}): TickDeps {
    return {
      core: ctx,
      logger,
      batchSize: 10,
      maxBatches: 3,
      leaseSeconds: 1800,
      enqueuer: {
        enqueue: (jobs) => {
          enqueued.push(jobs);
          return Promise.resolve();
        },
      },
      ...overrides,
    };
  }

  it('claims due feeds in batches and enqueues one valid job each', async () => {
    for (let i = 0; i < 25; i++) await f.feed({ nextFetchAt: ctx.clock.now() });
    const batches: FetchJobToEnqueue[][] = [];
    const result = await runSchedulerTick(deps(batches));
    expect(result.claimed).toBe(25);
    expect(batches.map((b) => b.length)).toEqual([10, 10, 5]);
    for (const job of batches.flat()) {
      expect(fetchJobSchema.parse(job.data)).toEqual(job.data);
      expect(job.id).toBe(`fetch-${String(job.data.feedId)}-${job.data.claimToken}`);
    }
    expect((await runSchedulerTick(deps([]))).claimed).toBe(0);
  });

  it('caps the work per tick and reports the remaining lag', async () => {
    for (let i = 0; i < 40; i++) {
      await f.feed({ nextFetchAt: new Date(ctx.clock.nowMs() - 120_000) });
    }
    const registry = new Registry();
    const metrics = {
      claimed: new Counter({ name: 'claimed', help: 'x', registers: [registry] }),
      lagSeconds: new Gauge({ name: 'lag', help: 'x', registers: [registry] }),
    };
    const result = await runSchedulerTick(deps([], { metrics }));
    expect(result).toMatchObject({ claimed: 30, lagSeconds: 120 });
    expect(await registry.metrics()).toContain('lag 120');
    expect((await runSchedulerTick(deps([]))).lagSeconds).toBe(0);
  });

  it('leaves claimed feeds to be retried when enqueueing fails', async () => {
    await f.feed({ nextFetchAt: ctx.clock.now() });
    const broken = deps([], {
      enqueuer: { enqueue: () => Promise.reject(new Error('redis down')) },
    });
    await expect(runSchedulerTick(broken)).rejects.toThrow('redis down');
    ctx.clock.advance(1800 * 1000 + 1);
    expect((await runSchedulerTick(deps([]))).claimed).toBe(1);
  });

  it('puts real jobs on the BullMQ fetch queue, never twice for the same claim', async () => {
    await f.feed({ nextFetchAt: ctx.clock.now() });
    const queue = new Queue(QUEUES.fetch, {
      connection: connection!,
      prefix: `${redis!.prefix}bull`,
    });
    try {
      const captured: FetchJobToEnqueue[][] = [];
      const real = bullmqEnqueuer(queue);
      const enqueuer = {
        enqueue: async (jobs: FetchJobToEnqueue[]) => {
          captured.push(jobs);
          await real.enqueue(jobs);
          await real.enqueue(jobs); // a retried enqueue must not duplicate
        },
      };
      await runSchedulerTick(deps([], { enqueuer }));
      const waiting = await queue.getJobs(['waiting', 'prioritized']);
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toMatchObject({ name: JOBS.fetch.feed, id: captured[0]?.[0]?.id });
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});

describeIntegration('scheduler outbox relay', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 4);
  });

  const fetched = (feedId: number) => ({
    topic: FEED_FETCHED_TOPIC,
    payload: {
      feedId,
      fetchedAt: '2026-06-01T12:00:00.000Z',
      bodyHash: 'h',
      rawObjectKey: `raw/2026-06-01/${String(feedId)}/1.gz`,
      contentType: 'application/rss+xml',
      finalUrl: 'https://feed.example/rss',
      bytes: 10,
    },
    createdAt: ctx.clock.now(),
    availableAt: ctx.clock.now(),
  });

  it('relays feed.fetched rows once, as parse jobs with deterministic ids', async () => {
    const feed = await factories(ctx).feed({ nextFetchAt: new Date(ctx.clock.nowMs() + 3600_000) });
    await ctx.db.insert(outbox).values([fetched(feed.id), fetched(feed.id)]);
    // Other topics are left for the phases that consume them.
    await ctx.db.insert(outbox).values({ ...fetched(feed.id), topic: 'entries.ingested' });
    const jobs: ProcessJobToEnqueue[][] = [];
    const deps = {
      core: ctx,
      logger,
      batchSize: 10,
      maxBatches: 3,
      leaseSeconds: 1800,
      enqueuer: { enqueue: () => Promise.resolve() },
      processEnqueuer: {
        enqueue: (batch: ProcessJobToEnqueue[]) => {
          jobs.push(batch);
          return Promise.resolve();
        },
      },
    };
    expect((await runSchedulerTick(deps)).relayed).toBe(2);
    expect((await runSchedulerTick(deps)).relayed).toBe(0);
    const flat = jobs.flat();
    expect(flat.map((j) => j.id)).toEqual(flat.map((j) => `outbox-${String(j.data.outboxId)}`));
    expect(flat[0]?.data).toMatchObject({
      feedId: feed.id,
      rawObjectKey: `raw/2026-06-01/${String(feed.id)}/1.gz`,
    });
    const pending = await ctx.db.select().from(outbox).where(isNull(outbox.processedAt));
    expect(pending.map((o) => o.topic)).toEqual(['entries.ingested']);
  });

  it('keeps rows pending when the queue is down, and skips malformed ones', async () => {
    const feed = await factories(ctx).feed({ nextFetchAt: new Date(ctx.clock.nowMs() + 3600_000) });
    await ctx.db.insert(outbox).values(fetched(feed.id));
    const down = {
      core: ctx,
      logger,
      batchSize: 10,
      maxBatches: 1,
      leaseSeconds: 1800,
      enqueuer: { enqueue: () => Promise.resolve() },
      processEnqueuer: { enqueue: () => Promise.reject(new Error('redis down')) },
    };
    await expect(runSchedulerTick(down)).rejects.toThrow('redis down');
    expect(await ctx.db.select().from(outbox).where(isNull(outbox.processedAt))).toHaveLength(1);

    await ctx.db.insert(outbox).values({ ...fetched(feed.id), payload: { feedId: 'nope' } });
    const ok = { ...down, processEnqueuer: { enqueue: () => Promise.resolve() } };
    expect((await runSchedulerTick(ok)).relayed).toBe(2);
  });
});

describeIntegration('scheduler content routes', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 5);
  });

  it('relays ingested entries to content jobs and extract requests to extract jobs', async () => {
    const now = ctx.clock.now();
    const rows = await ctx.db
      .insert(outbox)
      .values([
        {
          topic: 'entries.ingested',
          payload: { feedId: 1, entryIds: [3, 4], fetchedAt: now.toISOString() },
          createdAt: now,
          availableAt: now,
        },
        { topic: 'entry.extract', payload: { entryId: 4 }, createdAt: now, availableAt: now },
        { topic: 'entry.extract', payload: { entryId: 'x' }, createdAt: now, availableAt: now },
      ])
      .returning({ id: outbox.id });
    const content: { id: string; data: unknown }[] = [];
    const extract: { id: string; data: unknown }[] = [];
    const result = await runSchedulerTick({
      core: ctx,
      logger,
      batchSize: 10,
      maxBatches: 2,
      leaseSeconds: 1800,
      enqueuer: { enqueue: () => Promise.resolve() },
      routes: [
        contentRoute((jobs) => {
          content.push(...jobs);
          return Promise.resolve();
        }),
        extractRoute((jobs) => {
          extract.push(...jobs);
          return Promise.resolve();
        }),
      ],
    });
    expect(result.relayed).toBe(3);
    expect(content).toEqual([
      { id: `outbox-${String(rows[0]?.id)}`, data: { entryIds: [3, 4], force: false } },
    ]);
    expect(extract).toEqual([
      { id: `outbox-${String(rows[1]?.id)}`, data: { entryId: 4, fromSnapshot: false } },
    ]);
    expect(await ctx.db.select().from(outbox).where(isNull(outbox.processedAt))).toHaveLength(0);
  });
});
