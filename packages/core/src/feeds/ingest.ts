import { createHash } from 'node:crypto';
import {
  entries,
  entryEnclosures,
  entryRevisions,
  feeds,
  outbox,
  type Transaction,
  subscriptions,
} from '@colophon/db';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { PAGE_IMAGE_TYPE } from '../content/content';
import type { CoreContext } from '../context';
import { backfillWatermark } from '../services/backfill';

/**
 * Turns a parsed feed document into entries (ADR 0009). Feeds and entries are global, so
 * this writes no user events. Idempotent: ingesting the same document twice changes nothing.
 *
 * The input types are declared here rather than imported from the parser package, keeping
 * core's dependencies to db/contracts (CLAUDE.md §4); the parser's output fits them as is.
 */

export interface IngestEnclosure {
  url: string;
  mimeType: string | null;
  lengthBytes: number | null;
  durationSeconds: number | null;
}

export interface IngestEntry {
  identityKey: string;
  guid: string | null;
  url: string | null;
  canonicalUrl: string | null;
  title: string | null;
  author: string | null;
  publishedAt: string | null;
  publishedAtEstimated: boolean;
  summaryHtml: string | null;
  contentHtml: string | null;
  enclosures: IngestEnclosure[];
}

export interface IngestDocument {
  title: string | null;
  siteUrl: string | null;
  description: string | null;
  lang: string | null;
  iconUrl: string | null;
  updatePeriodSeconds: number | null;
  entries: IngestEntry[];
}

export interface IngestOptions {
  /** When the document was fetched: orders updates and fills missing dates. */
  fetchedAt: Date;
  /**
   * Articles dated before this are not added to a feed we already know: the clean-up removed
   * them, and a feed that lists its whole archive would bring them back as new every time.
   */
  ignoreBefore?: Date;
  /** Revisions kept per entry (owner decision: 20). */
  maxRevisions?: number;
}

export interface IngestStats {
  created: number;
  updated: number;
  unchanged: number;
  /** Entries whose identity changed (re-GUID) but were matched to an existing entry. */
  rematched: number;
  /** Updates skipped because a newer fetch had already changed the entry. */
  stale: number;
  /** Left out because they are older than what we keep. */
  tooOld: number;
  /** True when the re-GUID guard engaged for this document. */
  reGuidSuspected: boolean;
}

/** Outbox topic for new or changed entries; Phase 5 sanitizes them. */
export const ENTRIES_INGESTED_TOPIC = 'entries.ingested';

export const DEFAULT_MAX_REVISIONS = 20;
/** The re-GUID guard engages for documents at least this big... */
const REGUID_MIN_ENTRIES = 10;
/** ...when more than this share of entries look new. */
const REGUID_NEW_SHARE = 0.5;
const DAY_MS = 86_400_000;

const isPicture = (e: IngestEnclosure) => e.mimeType?.startsWith('image/') ?? false;

/** Changes to these fields make a new revision; dates and authors alone do not. */
export function contentHash(entry: IngestEntry): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        entry.title,
        entry.canonicalUrl ?? entry.url,
        entry.summaryHtml,
        entry.contentHtml,
        entry.enclosures.filter((e) => !isPicture(e)).map((e) => e.url),
        // Only that there is one: picture addresses often change on every fetch.
        ...(entry.enclosures.some(isPicture) ? ['picture'] : []),
      ]),
    )
    .digest('hex');
}

interface Existing {
  id: number;
  identityKey: string;
  contentHash: string;
  updatedAt: Date;
  title: string | null;
  canonicalUrl: string | null;
  publishedAt: Date | null;
  publishedAtEstimated: boolean;
  sourceContentHtml: string | null;
}

const existingColumns = {
  id: entries.id,
  identityKey: entries.identityKey,
  contentHash: entries.contentHash,
  updatedAt: entries.updatedAt,
  title: entries.title,
  canonicalUrl: entries.canonicalUrl,
  publishedAt: entries.publishedAt,
  publishedAtEstimated: entries.publishedAtEstimated,
  sourceContentHtml: entries.sourceContentHtml,
};

/**
 * Re-GUID guard: when a platform migration gives every post a new ID, most of a document
 * suddenly looks new. Before inserting, look for each "new" entry among the feed's existing
 * ones by canonical URL, then by exact title within a day of the same date.
 */
async function rematch(tx: Transaction, feedId: number, fresh: IngestEntry[], known: Set<string>) {
  const matches = new Map<string, Existing>();
  const urls = fresh.flatMap((e) => (e.canonicalUrl ? [e.canonicalUrl] : []));
  const byUrl = urls.length
    ? await tx
        .select(existingColumns)
        .from(entries)
        .where(
          and(
            eq(entries.feedId, feedId),
            inArray(entries.canonicalUrl, urls),
            notInArray(entries.identityKey, [...known]),
          ),
        )
    : [];
  const titles = fresh.flatMap((e) => (e.title ? [e.title] : []));
  const byTitle = titles.length
    ? await tx
        .select(existingColumns)
        .from(entries)
        .where(
          and(
            eq(entries.feedId, feedId),
            inArray(entries.title, titles),
            notInArray(entries.identityKey, [...known]),
          ),
        )
    : [];
  const taken = new Set<number>();
  for (const entry of fresh) {
    const urlMatch = byUrl.find((x) => x.canonicalUrl === entry.canonicalUrl && !taken.has(x.id));
    const when =
      entry.publishedAt && !entry.publishedAtEstimated ? Date.parse(entry.publishedAt) : null;
    const titleMatch = byTitle.find(
      (x) =>
        !taken.has(x.id) &&
        x.title === entry.title &&
        when !== null &&
        x.publishedAt !== null &&
        Math.abs(x.publishedAt.getTime() - when) <= DAY_MS,
    );
    const match = (entry.canonicalUrl ? urlMatch : undefined) ?? titleMatch;
    if (match) {
      taken.add(match.id);
      matches.set(entry.identityKey, match);
    }
  }
  return matches;
}

/**
 * Applies one parsed document to a feed in one transaction: new entries are inserted
 * (oldest first, so ids follow publication order), changed ones are updated with the old
 * version kept as a revision, feed metadata is refreshed, and an outbox row asks Phase 5 to
 * sanitize whatever was new or changed.
 */
export async function ingestFeedDocument(
  ctx: CoreContext,
  feedId: number,
  doc: IngestDocument,
  options: IngestOptions,
): Promise<IngestStats> {
  const { fetchedAt } = options;
  const maxRevisions = options.maxRevisions ?? DEFAULT_MAX_REVISIONS;
  const stats: IngestStats = {
    created: 0,
    updated: 0,
    unchanged: 0,
    rematched: 0,
    stale: 0,
    tooOld: 0,
    reGuidSuspected: false,
  };

  // The first occurrence of an identity wins; feeds do repeat GUIDs.
  const seen = new Set<string>();
  const incoming = doc.entries.filter((e) => !seen.has(e.identityKey) && seen.add(e.identityKey));

  return ctx.db.transaction(async (tx) => {
    // One ingest per feed at a time, so concurrent jobs never race on the same entries.
    await tx.execute(sql`select pg_advisory_xact_lock(${feedId})`);

    const keys = incoming.map((e) => e.identityKey);
    const found = keys.length
      ? await tx
          .select(existingColumns)
          .from(entries)
          .where(and(eq(entries.feedId, feedId), inArray(entries.identityKey, keys)))
      : [];
    const existing = new Map<string, Existing>(found.map((row) => [row.identityKey, row]));

    // A feed seen for the first time is all new by definition; only a feed with history
    // can have re-issued its ids.
    const hasHistory =
      found.length > 0 ||
      (await tx.select({ id: entries.id }).from(entries).where(eq(entries.feedId, feedId)).limit(1))
        .length > 0;
    const tooOld = (e: IngestEntry) =>
      hasHistory &&
      options.ignoreBefore !== undefined &&
      e.publishedAt !== null &&
      !e.publishedAtEstimated &&
      new Date(e.publishedAt) < options.ignoreBefore;
    const fresh = incoming.filter((e) => !existing.has(e.identityKey) && !tooOld(e));
    let rematched = new Map<string, Existing>();
    if (
      hasHistory &&
      incoming.length >= REGUID_MIN_ENTRIES &&
      fresh.length / incoming.length > REGUID_NEW_SHARE
    ) {
      stats.reGuidSuspected = true;
      rematched = await rematch(tx, feedId, fresh, new Set(existing.keys()));
      stats.rematched = rematched.size;
    }

    const touched: number[] = [];
    const toInsert: IngestEntry[] = [];
    for (const entry of incoming) {
      const current = existing.get(entry.identityKey) ?? rematched.get(entry.identityKey);
      if (!current) {
        if (tooOld(entry)) stats.tooOld += 1;
        else toInsert.push(entry);
        continue;
      }
      const hash = contentHash(entry);
      const isRematch = !existing.has(entry.identityKey);
      if (hash === current.contentHash && !isRematch) {
        stats.unchanged += 1;
        continue;
      }
      if (fetchedAt < current.updatedAt) {
        // An older download processed late; the entry already shows newer content.
        stats.stale += 1;
        continue;
      }
      if (hash !== current.contentHash) {
        await tx.insert(entryRevisions).values({
          entryId: current.id,
          contentHash: current.contentHash,
          title: current.title,
          contentHtml: current.sourceContentHtml,
          detectedAt: fetchedAt,
        });
        // Keep only the newest revisions.
        await tx.execute(sql`
          delete from ${entryRevisions}
          where ${entryRevisions.entryId} = ${current.id}
            and ${entryRevisions.id} not in (
              select ${entryRevisions.id} from ${entryRevisions}
              where ${entryRevisions.entryId} = ${current.id}
              order by ${entryRevisions.id} desc limit ${maxRevisions}
            )`);
      }
      // A real date replaces a guessed one; a known date is never replaced by a guess.
      const betterDate =
        current.publishedAtEstimated && !entry.publishedAtEstimated && entry.publishedAt;
      await tx
        .update(entries)
        .set({
          // A rematched entry adopts the feed's new ID, so the next fetch recognizes it
          // even when too few items look new for the guard to engage again.
          identityKey: entry.identityKey,
          guid: entry.guid,
          url: entry.url,
          canonicalUrl: entry.canonicalUrl,
          title: entry.title,
          author: entry.author,
          sourceSummaryHtml: entry.summaryHtml,
          sourceContentHtml: entry.contentHtml,
          contentHash: hash,
          // Changed source means the sanitized copy is out of date (Phase 5 redoes it).
          sanitizerVersion: 0,
          updatedAt: fetchedAt,
          ...(betterDate ? { publishedAt: new Date(betterDate), publishedAtEstimated: false } : {}),
        })
        .where(eq(entries.id, current.id));
      await tx
        .delete(entryEnclosures)
        .where(
          and(
            eq(entryEnclosures.entryId, current.id),
            sql`${entryEnclosures.mimeType} is distinct from ${PAGE_IMAGE_TYPE}`,
          ),
        );
      if (entry.enclosures.length) {
        await tx
          .insert(entryEnclosures)
          .values(entry.enclosures.map((e) => ({ entryId: current.id, ...e })));
      }
      touched.push(current.id);
      stats.updated += 1;
    }

    // Oldest first, so entry ids (the read-watermark order) follow publication order.
    // Feeds list newest first, so ties keep reverse document order.
    const ordered = toInsert
      .map((entry, index) => ({
        entry,
        index,
        at: entry.publishedAt ? Date.parse(entry.publishedAt) : fetchedAt.getTime(),
      }))
      .sort((a, b) => a.at - b.at || b.index - a.index)
      .map((x) => x.entry);
    for (const entry of ordered) {
      const [row] = await tx
        .insert(entries)
        .values({
          feedId,
          identityKey: entry.identityKey,
          guid: entry.guid,
          url: entry.url,
          canonicalUrl: entry.canonicalUrl,
          title: entry.title,
          author: entry.author,
          sourceSummaryHtml: entry.summaryHtml,
          sourceContentHtml: entry.contentHtml,
          contentHash: contentHash(entry),
          publishedAt: entry.publishedAt ? new Date(entry.publishedAt) : fetchedAt,
          publishedAtEstimated: entry.publishedAtEstimated || !entry.publishedAt,
          ingestedAt: fetchedAt,
          updatedAt: fetchedAt,
        })
        .onConflictDoNothing({ target: [entries.feedId, entries.identityKey] })
        .returning({ id: entries.id });
      if (!row) continue;
      if (entry.enclosures.length) {
        await tx
          .insert(entryEnclosures)
          .values(entry.enclosures.map((e) => ({ entryId: row.id, ...e })));
      }
      touched.push(row.id);
      stats.created += 1;
    }

    // Feed metadata: take what the document says, keep what it omits.
    const postingGap = medianPostingGapSeconds(incoming);
    await tx
      .update(feeds)
      .set({
        ...(doc.title ? { title: doc.title } : {}),
        ...(doc.siteUrl ? { siteUrl: doc.siteUrl } : {}),
        ...(doc.description ? { description: doc.description } : {}),
        ...(doc.lang ? { lang: doc.lang } : {}),
        ...(doc.iconUrl ? { iconUrl: doc.iconUrl } : {}),
        updatePeriodSeconds: doc.updatePeriodSeconds,
        // Real posting dates sharpen the fetch-based estimate (ADR 0008/0009).
        ...(postingGap !== null
          ? {
              ewmaGapSeconds: sql`case when ${feeds.ewmaGapSeconds} is null then ${postingGap}
                                       else 0.5 * ${feeds.ewmaGapSeconds} + 0.5 * ${postingGap} end`,
            }
          : {}),
        updatedAt: fetchedAt,
      })
      .where(eq(feeds.id, feedId));

    if (touched.length > 0) {
      await tx.insert(outbox).values({
        topic: ENTRIES_INGESTED_TOPIC,
        payload: { feedId, entryIds: touched, fetchedAt: fetchedAt.toISOString() },
        createdAt: fetchedAt,
        availableAt: fetchedAt,
      });
    }
    // A feed's first entries: subscribers who joined while it was still empty (an import,
    // say) get the same start as anyone subscribing now, the newest few unread.
    if (!hasHistory && stats.created > 0) {
      const watermark = await backfillWatermark(tx, feedId);
      await tx
        .update(subscriptions)
        .set({ readWatermarkEntryId: watermark })
        .where(and(eq(subscriptions.feedId, feedId), eq(subscriptions.readWatermarkEntryId, 0)));
    }
    return stats;
  });
}

/**
 * Median gap between consecutive real publication dates in the document, in seconds, or
 * null with fewer than three dated entries. The median ignores one-off bursts and gaps.
 */
export function medianPostingGapSeconds(list: IngestEntry[]): number | null {
  const times = list
    .flatMap((e) => (e.publishedAt && !e.publishedAtEstimated ? [Date.parse(e.publishedAt)] : []))
    .sort((a, b) => b - a)
    .slice(0, 20);
  if (times.length < 3) return null;
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const gap = ((times[i - 1] ?? 0) - (times[i] ?? 0)) / 1000;
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? (gaps[mid] ?? null) : ((gaps[mid - 1] ?? 0) + (gaps[mid] ?? 0)) / 2;
}
