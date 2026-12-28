import { entries, feeds } from '@colophon/db';
import {
  createTestContext,
  startMigratedDatabase,
  type MigratedTestDatabase,
} from '@colophon/db/testing';
import { createLogger } from '@colophon/observability';
import { createConcurrencyLimiter, createTokenBuckets } from '@colophon/rate-limit';
import {
  describeIntegration,
  seededRandom,
  startTestRedis,
  type TestRedis,
} from '@colophon/testing';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PolitenessSettings } from '../processors/fetch';
import { memoryRawPayloadStore } from '../storage/raw-payloads';
import {
  generateFarm,
  politenessViolations,
  runFarm,
  simulatedFetcher,
  type FetchVisit,
  type SiteState,
} from './simulation';

/**
 * The Phase 3 exit criterion. `pnpm check` runs a small farm; `pnpm farm` runs the full
 * 25,000 feeds for 24 simulated hours (FARM_FEEDS / FARM_HOURS override either).
 */
const FEEDS = Number(process.env.FARM_FEEDS ?? 2000);
const HOURS = Number(process.env.FARM_HOURS ?? 6);
const VERBOSE = process.env.FARM_VERBOSE === '1';

const politeness: PolitenessSettings = {
  domain: { capacity: 3, refillPerSecond: 1 / 5 },
  sharedHost: { capacity: 10, refillPerSecond: 2 },
  perSiteConcurrency: 2,
  holdMs: 60_000,
  busyRetryMs: 2_000,
};

describeIntegration(`feed farm: ${String(FEEDS)} feeds × ${String(HOURS)} simulated hours`, () => {
  let t: MigratedTestDatabase | undefined;
  let redis: TestRedis | undefined;
  let connection: Redis | undefined;

  beforeAll(async () => {
    [t, redis] = await Promise.all([startMigratedDatabase(), startTestRedis()]);
    connection = new Redis(redis.url);
  }, 120_000);

  afterAll(async () => {
    await connection?.quit();
    await Promise.all([t?.stop(), redis?.stop()]);
  });

  it(
    'misses no deadline and never exceeds a site allowance',
    async () => {
      const core = createTestContext(t!.db, 11);
      const random = seededRandom(2026);
      const farm = generateFarm(FEEDS, random);
      const startMs = core.clock.nowMs();

      // Feeds arrive already spread over the first hour, as in a running system; a third
      // have readers active right now.
      const dueAt = new Map<number, { atMs: number; intervalSeconds: number }>();
      for (let i = 0; i < farm.length; i += 1000) {
        const rows = await core.db
          .insert(feeds)
          .values(
            farm.slice(i, i + 1000).map((feed, j) => ({
              url: feed.url,
              nextFetchAt: new Date(startMs + Math.floor(((i + j) / farm.length) * 3600_000)),
              subscriberCount: 1 + ((i + j) % 5),
              readersActiveAt: (i + j) % 3 === 0 ? core.clock.now() : null,
              createdAt: core.clock.now(),
              updatedAt: core.clock.now(),
            })),
          )
          .returning({
            id: feeds.id,
            nextFetchAt: feeds.nextFetchAt,
            intervalSeconds: feeds.intervalSeconds,
          });
        for (const row of rows)
          dueAt.set(row.id, {
            atMs: row.nextFetchAt.getTime(),
            intervalSeconds: row.intervalSeconds,
          });
      }

      const visits: FetchVisit[] = [];
      const sites = new Map<string, SiteState>();
      const store = memoryRawPayloadStore();
      const prefix = `${redis!.prefix}farm:`;
      const started = performance.now();
      const stats = await runFarm(
        {
          core,
          fetcher: simulatedFetcher(farm, core.clock, seededRandom(7), visits, sites),
          deps: {
            logger: createLogger({ service: 'farm', level: 'silent' }),
            store,
            random: seededRandom(99),
            leaseSeconds: 1800,
            politeness,
            buckets: createTokenBuckets({ redis: connection!, clock: core.clock, prefix }),
            concurrency: createConcurrencyLimiter({
              redis: connection!,
              clock: core.clock,
              prefix,
            }),
          },
          hours: HOURS,
          stepSeconds: 10,
          fetchesPerSecond: 20,
          leaseSeconds: 1800,
          processing: { store, logger: createLogger({ service: 'farm', level: 'silent' }) },
          onHour: VERBOSE
            ? (hour, s) => {
                console.log(
                  `hour ${String(hour)}: ${String(s.fetches)} fetches, ${String(s.deferred)} deferrals, ` +
                    `worst lateness ${s.worstLateSeconds.toFixed(0)} s, ${String(Math.round((performance.now() - started) / 1000))} s real`,
                );
              }
            : undefined,
        },
        dueAt,
      );

      const violations = politenessViolations(visits, politeness);
      const fetchedSites = new Set(visits.map((v) => v.site)).size;
      console.log(
        `farm: ${String(FEEDS)} feeds, ${String(HOURS)} h → ${String(stats.fetches)} fetches across ` +
          `${String(fetchedSites)} sites, ${String(stats.deferred)} politeness deferrals, ` +
          `worst lateness ${stats.worstLateSeconds.toFixed(0)} s, max queue ${String(stats.maxQueueLength)}, ` +
          `${String(violations.length)} allowance violations, ${String(stats.missedDeadlines.length)} missed deadlines ` +
          `(${String(Math.round((performance.now() - started) / 1000))} s real time)`,
      );

      // Phase 4 exit criterion: repeated fetches, edits, ID-less feeds, and re-GUIDs never
      // create a duplicate. Each feed holds exactly one entry per post it ever served.
      const counts = await core.db.execute<{ url: string; n: number; links: number }>(sql`
        select f.url, count(e.id)::int as n, count(distinct e.canonical_url)::int as links
        from ${feeds} f left join ${entries} e on e.feed_id = f.id group by f.url`);
      const wrong: { url: string; entries: number; distinctLinks: number; posts: number }[] = [];
      for (const row of counts.rows) {
        const posts = sites.get(row.url)?.served.size ?? 0;
        if (row.n !== posts || row.links !== posts)
          wrong.push({ url: row.url, entries: row.n, distinctLinks: row.links, posts });
      }
      const reGuidSites = farm.filter((f) => f.reGuid && sites.get(f.url)?.reGuided).length;
      console.log(
        `ingest: ${String(stats.parsed)} documents parsed, ${String(stats.parseErrors)} errors, ` +
          `${String(stats.entriesCreated)} entries created, ${String(stats.entriesUpdated)} updated, ` +
          `${String(stats.rematched)} re-GUID rematches on ${String(stats.reGuidDetected)} documents ` +
          `(${String(reGuidSites)} sites re-issued ids), ${String(wrong.length)} feeds with duplicates or gaps`,
      );
      expect(wrong.slice(0, 5)).toEqual([]);
      expect(stats.parseErrors).toBe(0);
      expect(stats.parsed).toBeGreaterThanOrEqual(stats.fetches * 0.3);
      expect(stats.entriesUpdated).toBeGreaterThan(0);
      if (reGuidSites > 0) expect(stats.rematched).toBeGreaterThan(0);

      expect(stats.missedDeadlines.slice(0, 5)).toEqual([]);
      expect(violations.slice(0, 5)).toEqual([]);
      expect(stats.stale).toBe(0);
      // Every feed was fetched at least once (the first hour covers them all).
      expect(stats.fetches).toBeGreaterThanOrEqual(FEEDS);
      // Politeness actually engaged: big sites and shared hosts had to wait.
      expect(stats.deferred).toBeGreaterThan(0);
    },
    Number(process.env.FARM_TIMEOUT_MS ?? 600_000),
  );
});
