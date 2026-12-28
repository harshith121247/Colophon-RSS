import { entries, entryEnclosures, entryRevisions, feeds, outbox } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { asc, eq, sql } from 'drizzle-orm';
import * as fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ENTRIES_INGESTED_TOPIC,
  ingestFeedDocument,
  medianPostingGapSeconds,
  type IngestDocument,
  type IngestEntry,
} from './ingest';
import { saveExtraction } from '../content/content';

const T0 = new Date('2026-06-01T12:00:00Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function entry(n: number, overrides: Partial<IngestEntry> = {}): IngestEntry {
  return {
    identityKey: `g:post-${String(n)}`,
    guid: `post-${String(n)}`,
    url: `https://blog.example/posts/${String(n)}`,
    canonicalUrl: `https://blog.example/posts/${String(n)}`,
    title: `Post ${String(n)}`,
    author: 'Ada',
    publishedAt: new Date(Date.UTC(2026, 4, n)).toISOString(),
    publishedAtEstimated: false,
    summaryHtml: `<p>Summary ${String(n)}</p>`,
    contentHtml: `<p>Content ${String(n)}</p>`,
    enclosures: [],
    ...overrides,
  };
}

function doc(list: IngestEntry[], overrides: Partial<IngestDocument> = {}): IngestDocument {
  return {
    title: 'Example Blog',
    siteUrl: 'https://blog.example/',
    description: 'Notes',
    lang: 'en',
    iconUrl: 'https://blog.example/icon.png',
    updatePeriodSeconds: 3600,
    entries: list,
    ...overrides,
  };
}

describeIntegration('feed ingest', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;
  let feedId: number;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(async () => {
    await t!.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
    ctx = createTestContext(t!.db, 3);
    f = factories(ctx);
    feedId = (await f.feed({ title: null })).id;
  });

  const rows = () =>
    ctx.db.select().from(entries).where(eq(entries.feedId, feedId)).orderBy(asc(entries.id));
  const ingested = () =>
    ctx.db.select().from(outbox).where(eq(outbox.topic, ENTRIES_INGESTED_TOPIC));

  it('leaves out articles the clean-up would delete, once the feed is known', async () => {
    const ignoreBefore = new Date(Date.UTC(2026, 4, 3));
    const options = { fetchedAt: T0, ignoreBefore };
    // The first time everything counts: a quiet blog must not look empty.
    const list = [entry(1), entry(2), entry(4)];
    expect(await ingestFeedDocument(ctx, feedId, doc(list), options)).toMatchObject({
      created: 3,
      tooOld: 0,
    });
    await ctx.db.delete(entries).where(eq(entries.identityKey, 'g:post-1'));
    const undated = entry(6, { publishedAt: null, publishedAtEstimated: true });
    const again = await ingestFeedDocument(ctx, feedId, doc([...list, entry(5), undated]), {
      ...options,
      fetchedAt: later(30),
    });
    expect(again).toMatchObject({ created: 2, tooOld: 1 });
    expect((await rows()).map((e) => e.identityKey)).not.toContain('g:post-1');
  });

  describe('first ingest', () => {
    it('inserts entries oldest first, with sources, enclosures, and feed metadata', async () => {
      // Feeds list newest first.
      const list = [
        entry(3, {
          enclosures: [
            {
              url: 'https://cdn.example/3.mp3',
              mimeType: 'audio/mpeg',
              lengthBytes: 10,
              durationSeconds: 60,
            },
          ],
        }),
        entry(2),
        entry(1),
      ];
      const stats = await ingestFeedDocument(ctx, feedId, doc(list), { fetchedAt: T0 });
      expect(stats).toEqual({
        created: 3,
        updated: 0,
        unchanged: 0,
        rematched: 0,
        stale: 0,
        tooOld: 0,
        reGuidSuspected: false,
      });

      const saved = await rows();
      expect(saved.map((e) => e.title)).toEqual(['Post 1', 'Post 2', 'Post 3']);
      expect(saved[2]).toMatchObject({
        sourceContentHtml: '<p>Content 3</p>',
        contentHtml: null, // sanitized copy comes in Phase 5
        sanitizerVersion: 0,
        publishedAtEstimated: false,
        ingestedAt: T0,
      });
      const enclosures = await ctx.db
        .select()
        .from(entryEnclosures)
        .where(eq(entryEnclosures.entryId, saved[2]!.id));
      expect(enclosures).toMatchObject([{ url: 'https://cdn.example/3.mp3', durationSeconds: 60 }]);

      const feed = await ctx.db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
      expect(feed).toMatchObject({
        title: 'Example Blog',
        siteUrl: 'https://blog.example/',
        lang: 'en',
        updatePeriodSeconds: 3600,
      });

      expect((await ingested()).map((o) => o.payload)).toEqual([
        { feedId, entryIds: saved.map((e) => e.id), fetchedAt: T0.toISOString() },
      ]);
    });

    it('collapses repeated identities and dates undated entries to the fetch time', async () => {
      const undated = entry(9, { publishedAt: null, publishedAtEstimated: true });
      await ingestFeedDocument(ctx, feedId, doc([entry(1), entry(1, { title: 'Dupe' }), undated]), {
        fetchedAt: T0,
      });
      const saved = await rows();
      expect(saved).toHaveLength(2);
      expect(saved.find((e) => e.identityKey === 'g:post-1')?.title).toBe('Post 1');
      expect(saved.find((e) => e.identityKey === 'g:post-9')).toMatchObject({
        publishedAt: T0,
        publishedAtEstimated: true,
      });
    });
  });

  describe('repeat ingests', () => {
    it('changes nothing when the same document arrives again', async () => {
      const d = doc([entry(2), entry(1)]);
      await ingestFeedDocument(ctx, feedId, d, { fetchedAt: T0 });
      const before = await rows();
      const stats = await ingestFeedDocument(ctx, feedId, d, { fetchedAt: later(30) });
      expect(stats).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
      expect(await rows()).toEqual(before);
      expect(await ingested()).toHaveLength(1);
      expect(await ctx.db.select().from(entryRevisions)).toEqual([]);
    });

    it('updates an edited entry and keeps the previous version as a revision', async () => {
      await ingestFeedDocument(ctx, feedId, doc([entry(1)]), { fetchedAt: T0 });
      const [original] = await rows();
      const stats = await ingestFeedDocument(
        ctx,
        feedId,
        doc([entry(1, { title: 'Post 1 (fixed typo)', contentHtml: '<p>Better</p>' })]),
        {
          fetchedAt: later(30),
        },
      );
      expect(stats).toMatchObject({ created: 0, updated: 1 });
      const [edited] = await rows();
      expect(edited).toMatchObject({
        id: original!.id,
        title: 'Post 1 (fixed typo)',
        sourceContentHtml: '<p>Better</p>',
        updatedAt: later(30),
      });
      expect(edited!.contentHash).not.toBe(original!.contentHash);
      expect(await ctx.db.select().from(entryRevisions)).toMatchObject([
        {
          entryId: original!.id,
          title: 'Post 1',
          contentHtml: '<p>Content 1</p>',
          contentHash: original!.contentHash,
        },
      ]);
      expect(await ingested()).toHaveLength(2);
    });

    it('keeps the photo found on the article’s page when the feed edits the article', async () => {
      await ingestFeedDocument(ctx, feedId, doc([entry(1)]), { fetchedAt: T0 });
      const [saved] = await rows();
      await saveExtraction(ctx, {
        entryId: saved!.id,
        status: 'paywalled',
        extractorVersion: 2,
        pageImage: 'https://cdn.example/cover.jpg',
      });
      const picture = { url: 'https://cdn.example/feed.jpg', mimeType: 'image/jpeg' };
      const edited = entry(1, {
        contentHtml: '<p>Edited</p>',
        enclosures: [{ ...picture, lengthBytes: null, durationSeconds: null }],
      });
      await ingestFeedDocument(ctx, feedId, doc([edited]), { fetchedAt: later(30) });
      const kept = await ctx.db.select().from(entryEnclosures).orderBy(asc(entryEnclosures.id));
      expect(kept.map((e) => e.url)).toEqual(['https://cdn.example/cover.jpg', picture.url]);
    });

    it('keeps only the newest 20 revisions per entry', async () => {
      await ingestFeedDocument(ctx, feedId, doc([entry(1)]), { fetchedAt: T0 });
      for (let i = 1; i <= 25; i++) {
        await ingestFeedDocument(
          ctx,
          feedId,
          doc([entry(1, { contentHtml: `<p>v${String(i)}</p>` })]),
          { fetchedAt: later(i) },
        );
      }
      const revisions = await ctx.db.select().from(entryRevisions).orderBy(asc(entryRevisions.id));
      expect(revisions).toHaveLength(20);
      expect(revisions.at(-1)?.contentHtml).toBe('<p>v24</p>');
      // 25 edits saved 25 old versions (the original, then v1–v24); the newest 20 start at v5.
      expect(revisions[0]?.contentHtml).toBe('<p>v5</p>');
    });

    it('ignores an older download processed after a newer one', async () => {
      await ingestFeedDocument(ctx, feedId, doc([entry(1, { contentHtml: '<p>new</p>' })]), {
        fetchedAt: later(60),
      });
      const stats = await ingestFeedDocument(
        ctx,
        feedId,
        doc([entry(1, { contentHtml: '<p>old</p>' })]),
        { fetchedAt: T0 },
      );
      expect(stats).toMatchObject({ stale: 1, updated: 0 });
      expect((await rows())[0]?.sourceContentHtml).toBe('<p>new</p>');
    });

    it('replaces a guessed date with a real one, never the reverse', async () => {
      await ingestFeedDocument(
        ctx,
        feedId,
        doc([entry(1, { publishedAt: null, publishedAtEstimated: true })]),
        { fetchedAt: T0 },
      );
      const real = '2026-05-01T08:00:00.000Z';
      await ingestFeedDocument(
        ctx,
        feedId,
        doc([entry(1, { publishedAt: real, title: 'changed' })]),
        { fetchedAt: later(10) },
      );
      expect((await rows())[0]).toMatchObject({
        publishedAt: new Date(real),
        publishedAtEstimated: false,
      });
      await ingestFeedDocument(
        ctx,
        feedId,
        doc([entry(1, { publishedAt: null, publishedAtEstimated: true, title: 'again' })]),
        {
          fetchedAt: later(20),
        },
      );
      expect((await rows())[0]).toMatchObject({
        publishedAt: new Date(real),
        publishedAtEstimated: false,
      });
    });
  });

  describe('re-GUID guard', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => entry(i + 1));

    it('matches a whole feed whose IDs all changed to the entries it already has', async () => {
      await ingestFeedDocument(ctx, feedId, doc(twelve), { fetchedAt: T0 });
      const before = await rows();
      // A blog moved platforms: every post has a new GUID, same URL.
      const migrated = twelve.map((e, i) => ({
        ...e,
        identityKey: `g:new-${String(i)}`,
        guid: `new-${String(i)}`,
      }));
      const stats = await ingestFeedDocument(ctx, feedId, doc(migrated), { fetchedAt: later(30) });
      expect(stats).toMatchObject({ reGuidSuspected: true, rematched: 12, created: 0 });
      const after = await rows();
      expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id));
      expect(after.map((e) => e.guid)).toEqual(
        Array.from({ length: 12 }, (_, i) => `new-${String(i)}`),
      );
      // The next fetch sees the new IDs as known.
      const again = await ingestFeedDocument(ctx, feedId, doc(migrated), { fetchedAt: later(60) });
      expect(again.created).toBe(0);
    });

    it('adopts the new IDs, so later fetches with mostly known items add no duplicates', async () => {
      await ingestFeedDocument(ctx, feedId, doc(twelve), { fetchedAt: T0 });
      const renamed = (n: number) =>
        entry(n, { identityKey: `g:new-${String(n)}`, guid: `new-${String(n)}` });
      await ingestFeedDocument(ctx, feedId, doc(twelve.map((_, i) => renamed(i + 1))), {
        fetchedAt: later(30),
      });
      // Found by the farm: four new posts push four old ones out. Only a third of the items
      // are unknown, so the guard stays off; the rematched ones must already be known.
      const shifted = Array.from({ length: 12 }, (_, i) => renamed(i + 5));
      const stats = await ingestFeedDocument(ctx, feedId, doc(shifted), { fetchedAt: later(60) });
      expect(stats).toMatchObject({ reGuidSuspected: false, created: 4 });
      expect(await rows()).toHaveLength(16);
    });

    it('falls back to title and date when URLs changed too', async () => {
      await ingestFeedDocument(ctx, feedId, doc(twelve), { fetchedAt: T0 });
      const moved = twelve.map((e, i) => ({
        ...e,
        identityKey: `g:moved-${String(i)}`,
        guid: `moved-${String(i)}`,
        url: `https://new.example/p/${String(i)}`,
        canonicalUrl: `https://new.example/p/${String(i)}`,
      }));
      const stats = await ingestFeedDocument(ctx, feedId, doc(moved), { fetchedAt: later(30) });
      expect(stats).toMatchObject({ rematched: 12, created: 0 });
      expect(await rows()).toHaveLength(12);
    });

    it('still accepts genuinely new posts', async () => {
      await ingestFeedDocument(ctx, feedId, doc(twelve.slice(0, 2)), { fetchedAt: T0 });
      const fresh = Array.from({ length: 12 }, (_, i) => entry(i + 100));
      const stats = await ingestFeedDocument(ctx, feedId, doc(fresh), { fetchedAt: later(30) });
      expect(stats).toMatchObject({ reGuidSuspected: true, rematched: 0, created: 12 });
      expect(await rows()).toHaveLength(14);
    });

    it('does not engage on a feed seen for the first time', async () => {
      const list = Array.from({ length: 12 }, (_, i) => entry(i + 1));
      const stats = await ingestFeedDocument(ctx, feedId, doc(list), { fetchedAt: T0 });
      expect(stats).toMatchObject({ created: 12, reGuidSuspected: false, rematched: 0 });
    });
  });

  it('never duplicates entries when the same document is ingested concurrently', async () => {
    const d = doc(Array.from({ length: 30 }, (_, i) => entry(i + 1)));
    const results = await Promise.all(
      [1, 2, 3].map(() => ingestFeedDocument(ctx, feedId, d, { fetchedAt: T0 })),
    );
    expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(30);
    expect(await rows()).toHaveLength(30);
  });

  it('feeds real posting gaps into the schedule estimate', async () => {
    // Posts every 2 days.
    const list = Array.from({ length: 6 }, (_, i) =>
      entry(i + 1, { publishedAt: new Date(Date.UTC(2026, 4, 1 + i * 2)).toISOString() }),
    );
    expect(medianPostingGapSeconds(list)).toBe(2 * 86_400);
    await ingestFeedDocument(ctx, feedId, doc(list), { fetchedAt: T0 });
    const feed = await ctx.db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
    expect(feed?.ewmaGapSeconds).toBe(2 * 86_400);
  });

  it('holds its invariants for any sequence of feed updates (property test)', async () => {
    // A pool of posts, each with a few possible versions; every fetch shows a random window.
    const fetchArb = fc.array(
      fc.record({
        from: fc.nat(30),
        size: fc.integer({ min: 1, max: 15 }),
        version: fc.nat(2),
        dupe: fc.boolean(),
      }),
      { minLength: 1, maxLength: 8 },
    );
    await fc.assert(
      fc.property(fetchArb, async (fetches) => {
        await ctx.db.execute(sql`truncate ${feeds}, ${outbox} cascade`);
        const id = (await f.feed()).id;
        const identities = new Set<string>();
        let minute = 0;
        for (const fetch of fetches) {
          const list = Array.from({ length: fetch.size }, (_, i) =>
            entry(fetch.from + i, { contentHtml: `<p>v${String(fetch.version)}</p>` }),
          );
          if (fetch.dupe) list.push(...list.slice(0, 2));
          list.forEach((e) => identities.add(e.identityKey));
          await ingestFeedDocument(ctx, id, doc(list), { fetchedAt: later((minute += 15)) });
        }
        const saved = await ctx.db.select().from(entries).where(eq(entries.feedId, id));
        // Exactly one entry per identity ever seen; nothing lost, nothing duplicated.
        expect(saved).toHaveLength(identities.size);
        // Ingesting the last document again is a no-op.
        const last = fetches.at(-1)!;
        const replay = Array.from({ length: last.size }, (_, i) =>
          entry(last.from + i, { contentHtml: `<p>v${String(last.version)}</p>` }),
        );
        const stats = await ingestFeedDocument(ctx, id, doc(replay), {
          fetchedAt: later(minute + 15),
        });
        expect(stats.created + stats.updated).toBe(0);
      }),
      { numRuns: 40 },
    );
  }, 120_000);
});
