import { createHash } from 'node:crypto';
import { SANITIZER_VERSION, createImageSigner } from '@colophon/content';
import { ENTRY_EXTRACT_TOPIC, findExtractionsToRedo } from '@colophon/core';
import { entries, entryEnclosures, entryLinks, feeds, outbox } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { EXTRACTOR_VERSION } from '@colophon/extractor';
import { buildUserAgent, createFetcher, type Fetcher } from '@colophon/fetcher';
import { allowFixtureServer } from '@colophon/fetcher/testing';
import { createLogger } from '@colophon/observability';
import type { ConcurrencyLimiter, TokenBuckets } from '@colophon/rate-limit';
import {
  describeIntegration,
  seededRandom,
  startFixtureServer,
  type FixtureServer,
} from '@colophon/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRedirectResolver } from './content/redirects';
import { runContentJob } from './processors/content';
import { runExtractJob, type ExtractDeps } from './processors/extract';
import { queueReprocessing } from './processors/reprocess';
import { memoryRawPayloadStore } from './storage/raw-payloads';

const logger = createLogger({ service: 'content-test', level: 'silent' });
const signImage = createImageSigner([{ id: 'k1', secret: 's'.repeat(40) }]);
const openBuckets: TokenBuckets = {
  take: () => Promise.resolve({ allowed: true, tokens: 1, retryAfterMs: 0 }),
};
const openSlots: ConcurrencyLimiter = {
  acquire: () => Promise.resolve(true),
  release: () => Promise.resolve(),
  held: () => Promise.resolve(0),
};
const politeness = {
  domain: { capacity: 3, refillPerSecond: 1 },
  sharedHost: { capacity: 10, refillPerSecond: 2 },
  perSiteConcurrency: 2,
  holdMs: 60_000,
  busyRetryMs: 2000,
};

const TEASER =
  '<p>The first lines of a longer piece… <a href="https://t.co/abc?utm_source=rss">Continue reading</a></p>';
const FULL =
  `<p>${'A complete article sentence with enough words to count. '.repeat(40)}</p>` +
  '<p><img src="https://cdn.example/photo.jpg" alt="Photo"><img src="https://pixel.wp.com/g.gif" width="1" height="1">' +
  '<a href="https://other.example/a?fbclid=x">Other</a> <a href="https://www.google.com/url?q=https%3A%2F%2Fthird.example%2F">Third</a></p>' +
  '<script>alert(1)</script>';

describeIntegration('content pipeline', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let server: FixtureServer;
  let fetcher: Fetcher;
  let feedId: number;
  let seq = 0;

  beforeAll(async () => {
    t = await startMigratedDatabase();
    server = await startFixtureServer();
    fetcher = createFetcher({
      clock: { now: () => new Date(), nowMs: () => Date.now() },
      userAgent: buildUserAgent('1.0', 'https://example.test/contact'),
      addressPolicy: allowFixtureServer,
    });
  }, 120_000);

  afterAll(async () => {
    await server.close();
    await t?.stop();
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 7);
    feedId = (await factories(ctx).feed({ subscriberCount: 1 })).id;
  });

  async function entry(fields: Partial<typeof entries.$inferInsert> = {}) {
    seq++;
    const [row] = await ctx.db
      .insert(entries)
      .values({
        feedId,
        identityKey: `g:${String(seq)}`,
        url: `${server.url}/pages/wordpress`,
        title: `Post ${String(seq)}`,
        contentHash: createHash('sha256').update(String(seq)).digest('hex'),
        ingestedAt: ctx.clock.now(),
        updatedAt: ctx.clock.now(),
        ...fields,
      })
      .returning();
    if (!row) throw new Error('insert failed');
    return row;
  }

  const load = async (id: number) =>
    (await ctx.db.select().from(entries).where(eq(entries.id, id)))[0];
  const linksOf = async (id: number) =>
    (
      await ctx.db
        .select()
        .from(entryLinks)
        .where(eq(entryLinks.entryId, id))
        .orderBy(asc(entryLinks.normalizedUrl))
    ).map((l) => l.normalizedUrl);
  const extractRequests = () =>
    ctx.db.select().from(outbox).where(eq(outbox.topic, ENTRY_EXTRACT_TOPIC));

  describe('content job', () => {
    it('sanitizes, strips trackers, signs images, builds the link graph, and reports removals', async () => {
      const e = await entry({
        sourceContentHtml: FULL,
        sourceSummaryHtml: '<p onclick="x()">Short summary</p>',
      });
      const out = await runContentJob(
        { entryIds: [e.id], force: false },
        { core: ctx, logger, signImage },
      );
      expect(out).toEqual({
        sanitized: 1,
        current: 0,
        stale: 0,
        extractionsQueued: 0,
        newlyVisibleFeedIds: [feedId],
      });
      const row = await load(e.id);
      expect(row?.sanitizerVersion).toBe(SANITIZER_VERSION);
      expect(row?.contentHtml).not.toMatch(/script|pixel\.wp\.com|fbclid|onclick/);
      expect(row?.contentHtml).toMatch(/<img src="\/api\/img\/k1\//);
      expect(row?.summaryHtml).toBe('<p>Short summary</p>');
      expect(row?.wordCount).toBeGreaterThan(300);
      expect(row?.removalReport).toMatchObject({
        trackersRemoved: 1,
        linksDecloaked: 1,
        paramsStripped: 1,
      });
      expect(await linksOf(e.id)).toEqual(['https://other.example/a', 'https://third.example/']);
      // A full article in an `auto` feed needs no full-text fetch.
      expect(await extractRequests()).toHaveLength(0);
    });

    it('queues a full-text fetch for teasers, unwrapping short links on the way', async () => {
      const e = await entry({ sourceSummaryHtml: TEASER });
      const out = await runContentJob(
        { entryIds: [e.id], force: false },
        {
          core: ctx,
          logger,
          signImage,
          resolveRedirect: () => Promise.resolve('https://dest.example/story'),
        },
      );
      expect(out.extractionsQueued).toBe(1);
      expect((await extractRequests()).map((r) => r.payload)).toEqual([{ entryId: e.id }]);
      expect(await linksOf(e.id)).toEqual(['https://dest.example/story']);
    });

    it('respects full_text_mode never and always', async () => {
      await ctx.db.update(feeds).set({ fullTextMode: 'never' }).where(eq(feeds.id, feedId));
      const teaser = await entry({ sourceSummaryHtml: TEASER });
      await runContentJob(
        { entryIds: [teaser.id], force: false },
        { core: ctx, logger, signImage },
      );
      expect(await extractRequests()).toHaveLength(0);
      await ctx.db.update(feeds).set({ fullTextMode: 'always' }).where(eq(feeds.id, feedId));
      const full = await entry({ sourceContentHtml: FULL });
      await runContentJob({ entryIds: [full.id], force: false }, { core: ctx, logger, signImage });
      expect(await extractRequests()).toHaveLength(1);
    });

    it('is idempotent and replaces links instead of adding them', async () => {
      const e = await entry({ sourceContentHtml: FULL });
      await runContentJob({ entryIds: [e.id], force: false }, { core: ctx, logger, signImage });
      const again = await runContentJob(
        { entryIds: [e.id], force: false },
        { core: ctx, logger, signImage },
      );
      expect(again).toMatchObject({ sanitized: 0, current: 1 });
      const forced = await runContentJob(
        { entryIds: [e.id], force: true },
        { core: ctx, logger, signImage },
      );
      expect(forced.sanitized).toBe(1);
      expect(await linksOf(e.id)).toHaveLength(2);
    });

    it('announces feeds whose entries just became readable, once, and survives a failed announcement', async () => {
      const a = await entry({ sourceContentHtml: FULL });
      const b = await entry({ sourceContentHtml: FULL });
      const notices: unknown[] = [];
      const announce = (n: unknown) => {
        notices.push(n);
        return Promise.resolve();
      };
      const out = await runContentJob(
        { entryIds: [a.id, b.id], force: false },
        { core: ctx, logger, signImage, announce },
      );
      expect(out.newlyVisibleFeedIds).toEqual([a.feedId]);
      expect(notices).toEqual([{ type: 'entries', feedIds: [a.feedId] }]);
      // Re-sanitizing already readable entries (a sanitizer upgrade) is not news.
      await runContentJob(
        { entryIds: [a.id], force: true },
        { core: ctx, logger, signImage, announce },
      );
      expect(notices).toHaveLength(1);
      const c = await entry({ sourceContentHtml: FULL });
      const failing = () => Promise.reject(new Error('redis down'));
      expect(
        await runContentJob(
          { entryIds: [c.id], force: false },
          { core: ctx, logger, signImage, announce: failing },
        ),
      ).toMatchObject({ sanitized: 1 });
    });

    it('skips an entry whose source changed meanwhile (the newer ingest queued its own job)', async () => {
      const e = await entry({ sourceContentHtml: FULL });
      const stale = await runContentJob(
        { entryIds: [e.id], force: false },
        {
          core: ctx,
          logger,
          signImage,
          // Simulates an ingest landing mid-job by changing the hash before the save.
          resolveRedirect: async () => {
            await ctx.db
              .update(entries)
              .set({ contentHash: 'changed' })
              .where(eq(entries.id, e.id));
            return null;
          },
        },
      );
      expect(stale.stale).toBe(0);
      const teaser = await entry({ sourceSummaryHtml: TEASER });
      const out = await runContentJob(
        { entryIds: [teaser.id], force: false },
        {
          core: ctx,
          logger,
          signImage,
          resolveRedirect: async () => {
            await ctx.db
              .update(entries)
              .set({ contentHash: 'changed' })
              .where(eq(entries.id, teaser.id));
            return null;
          },
        },
      );
      expect(out.stale).toBe(1);
      expect((await load(teaser.id))?.sanitizerVersion).toBe(0);
      expect(await extractRequests()).toHaveLength(0);
    });
  });

  describe('extract job', () => {
    const deps = (overrides: Partial<ExtractDeps> = {}): ExtractDeps => ({
      core: ctx,
      fetcher,
      buckets: openBuckets,
      concurrency: openSlots,
      politeness,
      snapshots: memoryRawPayloadStore('snapshots/'),
      signImage,
      random: seededRandom(1),
      logger,
      ...overrides,
    });

    async function teaserEntry(path: string) {
      const e = await entry({ url: `${server.url}${path}`, sourceSummaryHtml: TEASER });
      await runContentJob({ entryIds: [e.id], force: false }, { core: ctx, logger, signImage });
      return e;
    }

    it('fetches, extracts, stores a snapshot, and adds the article links', async () => {
      const e = await teaserEntry('/pages/wordpress');
      const d = deps();
      expect(await runExtractJob({ entryId: e.id, fromSnapshot: false }, 'job-1', d)).toEqual({
        status: 'recorded',
        result: 'ok',
      });
      const row = await load(e.id);
      expect(row).toMatchObject({ extractionStatus: 'ok', extractorVersion: EXTRACTOR_VERSION });
      expect(row?.extractedHtml).toMatch(/Mending|ferry|dock/);
      expect(row?.extractedHtml).not.toMatch(/Popular post|We use cookies|script/);
      expect(row?.wordCount).toBeGreaterThan(400);
      expect(row?.snapshotKey).toMatch(/^snapshots\/\d{4}-\d{2}-\d{2}\//);
      expect(await d.snapshots.get(row?.snapshotKey ?? '')).not.toBeNull();
      expect(await linksOf(e.id)).toContain('https://other.example/story');
      // Done once: a duplicate job does nothing.
      expect(await runExtractJob({ entryId: e.id, fromSnapshot: false }, 'job-2', d)).toEqual({
        status: 'skipped',
        reason: 'done',
      });
    });

    it('records paywalls, failures, and non-HTML links', async () => {
      const cases: [string, string][] = [
        ['/pages/paywalled', 'paywalled'],
        ['/pages/empty', 'empty'],
        ['/status/404', 'failed'],
        ['/images/photo.jpg', 'skipped'],
      ];
      for (const [path, status] of cases) {
        const e = await teaserEntry(path);
        expect(
          await runExtractJob({ entryId: e.id, fromSnapshot: false }, `job-${path}`, deps()),
        ).toEqual({
          status: 'recorded',
          result: status,
        });
      }
    });

    it('never erases a good extraction when a later attempt fails', async () => {
      const e = await teaserEntry('/pages/ghost');
      await runExtractJob({ entryId: e.id, fromSnapshot: false }, 'job-1', deps());
      const before = (await load(e.id))?.extractedHtml;
      const { saveExtraction } = await import('@colophon/core');
      await saveExtraction(ctx, {
        entryId: e.id,
        status: 'failed',
        extractorVersion: EXTRACTOR_VERSION,
      });
      expect((await load(e.id))?.extractedHtml).toBe(before);
    });

    it('redoes an outdated extraction from its snapshot without visiting the site', async () => {
      const e = await teaserEntry('/pages/substack');
      const snapshots = memoryRawPayloadStore('snapshots/');
      await runExtractJob({ entryId: e.id, fromSnapshot: false }, 'job-1', deps({ snapshots }));
      await ctx.db
        .update(entries)
        .set({ extractorVersion: 0, extractedHtml: 'old' })
        .where(eq(entries.id, e.id));
      const offline: Fetcher = { fetch: () => Promise.reject(new Error('must not fetch')) };
      expect(
        await runExtractJob(
          { entryId: e.id, fromSnapshot: true },
          'redo',
          deps({ snapshots, fetcher: offline }),
        ),
      ).toEqual({
        status: 'recorded',
        result: 'ok',
      });
      expect((await load(e.id))?.extractedHtml).toMatch(/workshop|tools/i);
    });

    it('adds the page’s cover photo once, and to articles read before this existed', async () => {
      const e = await teaserEntry('/pages/paywalled');
      const snapshots = memoryRawPayloadStore('snapshots/');
      const pictures = () =>
        ctx.db.select().from(entryEnclosures).where(eq(entryEnclosures.entryId, e.id));
      await runExtractJob({ entryId: e.id, fromSnapshot: false }, 'job-1', deps({ snapshots }));
      expect(await pictures()).toMatchObject([{ url: 'https://cdn.example/cover.jpg' }]);

      await ctx.db.delete(entryEnclosures);
      await ctx.db.update(entries).set({ extractorVersion: 1 }).where(eq(entries.id, e.id));
      expect(await findExtractionsToRedo(ctx, { version: EXTRACTOR_VERSION, limit: 9 })).toEqual([
        e.id,
      ]);
      for (const job of ['redo-1', 'redo-2'])
        await runExtractJob({ entryId: e.id, fromSnapshot: true }, job, deps({ snapshots }));
      expect(await pictures()).toHaveLength(1);
      expect(await findExtractionsToRedo(ctx, { version: EXTRACTOR_VERSION, limit: 9 })).toEqual(
        [],
      );
    });

    it('visits pages of feeds nobody follows only while they are news, and keeps no copy', async () => {
      const quiet = await factories(ctx).feed({ subscriberCount: 0 });
      const at = (days: number) => new Date(ctx.clock.nowMs() - days * 86_400_000);
      const teaser = { feedId: quiet.id, sourceSummaryHtml: TEASER };
      const old = await entry({ ...teaser, publishedAt: at(8) });
      const fresh = await entry({ ...teaser, publishedAt: at(1) });
      const job = { entryIds: [old.id, fresh.id], force: false };
      await runContentJob(job, { core: ctx, logger, signImage });
      expect((await extractRequests()).map((r) => r.payload)).toEqual([{ entryId: fresh.id }]);
      await runExtractJob({ entryId: fresh.id, fromSnapshot: false }, 'job-1', deps());
      expect(await load(fresh.id)).toMatchObject({ extractionStatus: 'ok', snapshotKey: null });
    });

    it('defers instead of waiting when the site allowance is used up', async () => {
      const e = await teaserEntry('/pages/wordpress');
      const empty: TokenBuckets = {
        take: () => Promise.resolve({ allowed: false, tokens: 0, retryAfterMs: 4000 }),
      };
      const busy: ConcurrencyLimiter = { ...openSlots, acquire: () => Promise.resolve(false) };
      const rate = await runExtractJob(
        { entryId: e.id, fromSnapshot: false },
        'j',
        deps({ buckets: empty }),
      );
      expect(rate.status).toBe('deferred');
      const slot = await runExtractJob(
        { entryId: e.id, fromSnapshot: false },
        'j',
        deps({ concurrency: busy }),
      );
      expect(slot.status).toBe('deferred');
      expect((await load(e.id))?.extractionStatus).toBeNull();
    });
  });

  describe('short-link resolver', () => {
    function memoryRedis() {
      const data = new Map<string, string>();
      return {
        data,
        get: (key: string) => Promise.resolve(data.get(key) ?? null),
        set: (key: string, value: string) => {
          data.set(key, value);
          return Promise.resolve('OK' as const);
        },
      };
    }

    it('follows redirects through the safe fetcher and caches the answer', async () => {
      let calls = 0;
      const counting: Fetcher = { fetch: (r) => ((calls += 1), fetcher.fetch(r)) };
      const redis = memoryRedis();
      const resolve = createRedirectResolver({
        fetcher: counting,
        redis,
        buckets: openBuckets,
        politeness,
        cacheSeconds: 60,
      });
      const short = `${server.url}/redirect/301?to=/pages/ghost`;
      expect(await resolve(short)).toBe(`${server.url}/pages/ghost`);
      expect(await resolve(short)).toBe(`${server.url}/pages/ghost`);
      expect(calls).toBe(1);
      expect(await resolve(`${server.url}/pages/ghost`)).toBeNull();
    });

    it('leaves the link alone when the site allowance is used up, without caching', async () => {
      const redis = memoryRedis();
      const resolve = createRedirectResolver({
        fetcher,
        redis,
        buckets: { take: () => Promise.resolve({ allowed: false, tokens: 0, retryAfterMs: 1000 }) },
        politeness,
        cacheSeconds: 60,
      });
      expect(await resolve(`${server.url}/redirect/301?to=/pages/ghost`)).toBeNull();
      expect(redis.data.size).toBe(0);
    });

    it('never adopts a redirect to a private address', async () => {
      const guarded = createFetcher({
        clock: { now: () => new Date(), nowMs: () => Date.now() },
        userAgent: buildUserAgent('1.0', 'https://example.test/contact'),
      });
      const resolve = createRedirectResolver({
        fetcher: guarded,
        redis: memoryRedis(),
        buckets: openBuckets,
        politeness,
        cacheSeconds: 60,
      });
      // The real policy refuses the loopback fixture server outright: nothing to adopt.
      expect(await resolve(`${server.url}/redirect/301?to=http://169.254.169.254/`)).toBeNull();
    });
  });

  describe('reprocessing (Phase 5 exit criterion)', () => {
    it('brings 10,000 entries to a new sanitizer version with no duplicates, and is idempotent', async () => {
      const N = 10_000;
      await ctx.db.execute(sql`
        insert into ${entries} (feed_id, identity_key, url, title, content_hash, ingested_at, updated_at, source_content_html)
        select ${feedId}, 'bulk-' || n, 'https://bulk.example/' || n, 'Bulk ' || n, md5(n::text), now(), now(),
          '<p>Entry ' || n || ' <a href="https://ref.example/' || (n % 50) || '?utm_source=x">ref</a> ' ||
          '<a href="https://shared.example/">shared</a><img src="https://cdn.example/' || n || '.jpg">' ||
          '<img src="https://pixel.wp.com/g.gif" width="1" height="1"><script>x()</script></p>'
        from generate_series(1, ${N}) as n`);

      const run = async (opts: { all?: boolean } = {}) => {
        const jobs: { entryIds: number[]; force: boolean }[] = [];
        const queued = await queueReprocessing(
          ctx,
          {
            content: (batch) => {
              jobs.push(...batch.map((b) => b.data));
              return Promise.resolve();
            },
            extract: () => Promise.resolve(),
          },
          { batchSize: 500, maxEntries: Number.MAX_SAFE_INTEGER, ...opts },
        );
        // The worker, four at a time.
        for (let i = 0; i < jobs.length; i += 4) {
          await Promise.all(
            jobs.slice(i, i + 4).map((job) => runContentJob(job, { core: ctx, logger, signImage })),
          );
        }
        return queued;
      };
      const counts = async () => {
        const [row] = await ctx.db
          .select({
            entries: sql<number>`(select count(*)::int from ${entries} where ${entries.feedId} = ${feedId})`,
            links: sql<number>`(select count(*)::int from ${entryLinks})`,
            current: sql<number>`(select count(*)::int from ${entries} where ${entries.sanitizerVersion} = ${SANITIZER_VERSION})`,
          })
          .from(sql`(select 1) as one`);
        return row;
      };

      expect((await run()).contentEntries).toBe(N);
      const first = await counts();
      expect(first).toEqual({ entries: N, links: 2 * N, current: N });

      // A newer sanitizer version is equivalent to every entry being one version behind.
      await ctx.db.update(entries).set({ sanitizerVersion: 0, contentHtml: null });
      expect((await run()).contentEntries).toBe(N);
      expect(await counts()).toEqual(first);
      const sample = await ctx.db
        .select({ html: entries.contentHtml })
        .from(entries)
        .where(and(eq(entries.feedId, feedId), eq(entries.identityKey, 'bulk-77')));
      expect(sample[0]?.html).toBe(
        '<p>Entry 77 <a href="https://ref.example/27" rel="noopener noreferrer">ref</a> ' +
          '<a href="https://shared.example/" rel="noopener noreferrer">shared</a>' +
          `<img src="${signImage('https://cdn.example/77.jpg') ?? ''}" loading="lazy" decoding="async"></p>`,
      );

      // Nothing left: another sweep queues nothing. --all redoes everything, still no duplicates.
      expect((await run()).contentEntries).toBe(0);
      expect((await run({ all: true })).contentEntries).toBe(N);
      expect(await counts()).toEqual(first);
    }, 600_000);
  });
});
