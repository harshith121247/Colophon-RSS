import { feeds, users } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { CATALOG, JOBS } from '@colophon/contracts';
import type { Fetcher, FetchResult } from '@colophon/fetcher';
import { createLogger } from '@colophon/observability';
import { FIXTURE_PNG, describeIntegration } from '@colophon/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { runMaintenanceJob } from './processors/maintenance';
import { memoryRawPayloadStore } from './storage/raw-payloads';

const DAY = 86_400_000;
const logger = createLogger({ service: 'icons-test', level: 'silent' });

describeIntegration('website icons', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  /** The pretend internet: address → body, or a failure. */
  let web: Map<string, string | Buffer>;
  let asked: string[];
  let turns: number;

  const fetcher: Fetcher = {
    fetch({ url }) {
      asked.push(url);
      const body = web.get(url);
      return Promise.resolve(
        (body === undefined
          ? { kind: 'error', errorClass: 'http_4xx' }
          : {
              kind: 'ok',
              finalUrl: url,
              contentType: 'text/html',
              body: Buffer.from(body),
            }) as FetchResult,
      );
    },
  };

  const sweep = () =>
    runMaintenanceJob(JOBS.maintenance.findSiteIcons, {
      core: ctx,
      store: memoryRawPayloadStore(),
      rawRetentionDays: 30,
      logger,
      siteIcons: {
        fetcher,
        buckets: {
          take: () => Promise.resolve({ allowed: turns-- > 0, tokens: 0, retryAfterMs: 1000 }),
        },
        concurrency: {
          acquire: () => Promise.resolve(true),
          release: () => Promise.resolve(),
          held: () => Promise.resolve(0),
        },
        politeness: {
          domain: { capacity: 3, refillPerSecond: 1 },
          sharedHost: { capacity: 10, refillPerSecond: 2 },
          perSiteConcurrency: 2,
          holdMs: 60_000,
          busyRetryMs: 2000,
        },
        maxSites: 10,
        parallel: 2,
      },
    });

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);
  afterAll(async () => {
    await t?.stop();
  });
  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${users} cascade`);
    ctx = createTestContext(t!.db, 7);
    web = new Map();
    asked = [];
    turns = 1000;
  });

  async function followedFeed(siteUrl: string, fields: Partial<typeof feeds.$inferInsert> = {}) {
    const f = factories(ctx);
    const feed = await f.feed({ siteUrl, ...fields });
    await f.subscription((await f.user()).id, feed.id);
    return feed.id;
  }
  const iconOf = async (id: number) =>
    (await ctx.db.select().from(feeds).where(eq(feeds.id, id)))[0]?.siteIconUrl;

  it('finds a website’s icon with one visit for all its feeds, then leaves it alone for a month', async () => {
    const a = await followedFeed('https://one.test/');
    const b = await followedFeed('https://one.test/');
    await factories(ctx).feed({ siteUrl: 'https://nobody-follows.test/' });
    web.set('https://one.test/', '<link rel="icon" sizes="64x64" href="/i.png">');
    web.set('https://one.test/i.png', FIXTURE_PNG);
    expect(await sweep()).toMatchObject({ found: 1, none: 0, unreachable: 0, deferred: 0 });
    expect([await iconOf(a), await iconOf(b)]).toEqual([
      'https://one.test/i.png',
      'https://one.test/i.png',
    ]);
    expect(asked).toEqual(['https://one.test/', 'https://one.test/i.png']);

    ctx.clock.advance(29 * DAY);
    expect(await sweep()).toMatchObject({ found: 0 });
    ctx.clock.advance(2 * DAY);
    expect(await sweep()).toMatchObject({ found: 1 });
  });

  it('believes the bytes, not the name: a page or drawing dressed as a PNG is refused', async () => {
    const id = await followedFeed('https://two.test/');
    web.set('https://two.test/', '<link rel="icon" href="/fake.png">');
    web.set('https://two.test/fake.png', '<svg onload="alert(1)"></svg>');
    expect(await sweep()).toMatchObject({ none: 1 });
    expect(await iconOf(id)).toBeNull();
    expect(asked).toContain('https://two.test/apple-touch-icon.png');
  });

  it('keeps the old icon when a website is down, and looks again the next day', async () => {
    const id = await followedFeed('https://three.test/', {
      siteIconUrl: 'https://three.test/o.png',
    });
    expect(await sweep()).toMatchObject({ unreachable: 1 });
    expect(await iconOf(id)).toBe('https://three.test/o.png');
    expect(await sweep()).toMatchObject({ unreachable: 0 });
    ctx.clock.advance(1.1 * DAY);
    expect(await sweep()).toMatchObject({ unreachable: 1 });
  });

  it('looks up websites in the catalog before anyone follows them', async () => {
    const offered = CATALOG[0]!.sites[0]!.feedUrl;
    const deps = { core: ctx, store: memoryRawPayloadStore(), rawRetentionDays: 30, logger };
    const job = JOBS.maintenance.keepCatalogReady;
    const total = CATALOG.flatMap((t) => t.sites).length;
    expect(await runMaintenanceJob(job, deps)).toMatchObject({ created: total });
    expect(await runMaintenanceJob(job, deps)).toMatchObject({ created: 0 });
    await ctx.db.update(feeds).set({ siteUrl: 'https://bbc.test/' }).where(eq(feeds.url, offered));
    web.set('https://bbc.test/', '<link rel="icon" href="/i.png">');
    web.set('https://bbc.test/i.png', FIXTURE_PNG);
    expect(await sweep()).toMatchObject({ found: 1 });
  });

  it('waits its turn for a busy website and picks it up on the next sweep', async () => {
    const id = await followedFeed('https://four.test/');
    web.set('https://four.test/', '');
    web.set('https://four.test/apple-touch-icon.png', FIXTURE_PNG);
    turns = 1;
    expect(await sweep()).toMatchObject({ deferred: 1 });
    expect(await iconOf(id)).toBeNull();
    turns = 10;
    expect(await sweep()).toMatchObject({ found: 1 });
  });
});
