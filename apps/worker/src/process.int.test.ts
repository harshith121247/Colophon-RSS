import type { ProcessJob } from '@colophon/contracts';
import { entries, feeds } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { createLogger } from '@colophon/observability';
import { describeIntegration } from '@colophon/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { runProcessJob } from './processors/process';
import { memoryRawPayloadStore, type RawPayloadStore } from './storage/raw-payloads';

const logger = createLogger({ service: 'process-test', level: 'silent' });

function rss(items: { guid: string; title: string; body?: string }[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Example Blog</title><link>https://blog.example/</link><ttl>120</ttl>
  ${items
    .map(
      (i, n) => `<item><guid isPermaLink="false">${i.guid}</guid><title>${i.title}</title>
      <link>https://blog.example/${i.guid}</link>
      <pubDate>Mon, 0${String(n + 1)} Jun 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>${i.body ?? 'Hello'} <a href="/about">about</a></p>]]></description></item>`,
    )
    .join('')}
</channel></rss>`;
}

describeIntegration('process job (parse + ingest)', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let store: RawPayloadStore;
  let feedId: number;
  let seq = 0;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(async () => {
    ctx = createTestContext(t!.db, 6);
    store = memoryRawPayloadStore();
    feedId = (await factories(ctx).feed()).id;
  });

  async function job(body: string, fetchedAt = '2026-06-10T00:00:00.000Z'): Promise<ProcessJob> {
    seq++;
    const key = `raw/2026-06-10/${String(feedId)}/${String(seq)}.gz`;
    await store.put(key, Buffer.from(body), 'application/rss+xml');
    return {
      outboxId: seq,
      feedId,
      fetchedAt,
      rawObjectKey: key,
      contentType: 'application/rss+xml; charset=utf-8',
      finalUrl: 'https://blog.example/feed',
    };
  }

  it('parses the saved body and stores clean, absolute entries', async () => {
    const out = await runProcessJob(
      await job(
        rss([
          { guid: 'a', title: 'First' },
          { guid: 'b', title: 'Second' },
        ]),
      ),
      { core: ctx, store, logger },
    );
    expect(out).toMatchObject({ status: 'ingested', format: 'rss', stats: { created: 2 } });
    const rows = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.feedId, feedId))
      .orderBy(asc(entries.id));
    expect(rows.map((r) => r.title)).toEqual(['First', 'Second']);
    expect(rows[0]?.sourceSummaryHtml).toContain('href="https://blog.example/about"');
    const [feed] = await ctx.db.select().from(feeds).where(eq(feeds.id, feedId));
    expect(feed?.title).toBe('Example Blog');
    expect(feed?.updatePeriodSeconds).toBe(7200);
  });

  it('is idempotent: the same job twice, or the same feed re-fetched, adds nothing', async () => {
    const body = rss([{ guid: 'a', title: 'First' }]);
    const first = await job(body);
    await runProcessJob(first, { core: ctx, store, logger });
    const again = await runProcessJob(first, { core: ctx, store, logger });
    const refetched = await runProcessJob(await job(body, '2026-06-10T01:00:00.000Z'), {
      core: ctx,
      store,
      logger,
    });
    expect(again).toMatchObject({ stats: { created: 0, unchanged: 1 } });
    expect(refetched).toMatchObject({ stats: { created: 0, unchanged: 1 } });
    expect(await ctx.db.select().from(entries).where(eq(entries.feedId, feedId))).toHaveLength(1);
  });

  it('marks the feed as a parse failure when the body is not a feed', async () => {
    const out = await runProcessJob(await job('<html><body>Not a feed</body></html>'), {
      core: ctx,
      store,
      logger,
    });
    expect(out).toEqual({ status: 'parse_error', reason: 'not_a_feed' });
    const [feed] = await ctx.db.select().from(feeds).where(eq(feeds.id, feedId));
    expect(feed?.lastErrorClass).toBe('parse');
  });

  it('skips quietly when the raw body has already expired', async () => {
    const j = await job(rss([]));
    const out = await runProcessJob(
      { ...j, rawObjectKey: 'raw/gone.gz' },
      { core: ctx, store, logger },
    );
    expect(out).toEqual({ status: 'missing_payload' });
  });

  it('never lets hostile XML expand entities', async () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><rss version="2.0"><channel><title>&c;</title>
<item><guid>x</guid><title>&c;</title></item></channel></rss>`;
    const out = await runProcessJob(await job(bomb), { core: ctx, store, logger });
    expect(out.status).toBe('ingested');
    const [row] = await ctx.db.select().from(entries).where(eq(entries.feedId, feedId));
    expect((row?.title ?? '').length).toBeLessThan(20);
  });
});
