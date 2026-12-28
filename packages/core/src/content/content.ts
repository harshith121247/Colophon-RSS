import {
  entries,
  entryEnclosures,
  entryLinks,
  feeds,
  outbox,
  type EntryRemovalReport,
  type ExtractionStatus,
  type FullTextMode,
} from '@colophon/db';
import { SEARCH_CONFIGS } from '@colophon/query-lang';
import { and, asc, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { CoreContext } from '../context';

/** Outbox topic: an entry should get a full-text fetch (written when it is sanitized). */
export const ENTRY_EXTRACT_TOPIC = 'entry.extract';

/** Everything the content worker needs to sanitize one entry. */
export interface ContentSource {
  id: number;
  feedId: number;
  url: string | null;
  contentHash: string;
  sanitizerVersion: number;
  sourceSummaryHtml: string | null;
  sourceContentHtml: string | null;
  /** Already-sanitized output, for a fresh comparison and for re-sanitizing on version bumps. */
  summaryHtml: string | null;
  contentHtml: string | null;
  extractedHtml: string | null;
  extractionStatus: ExtractionStatus | null;
  extractorVersion: number | null;
  publishedAt: Date | null;
  /** 0: only offered in the catalog so far. */
  subscriberCount: number;
  snapshotKey: string | null;
  lang: string | null;
  fullTextMode: FullTextMode;
}

export async function loadContentSources(
  ctx: CoreContext,
  entryIds: number[],
): Promise<ContentSource[]> {
  if (entryIds.length === 0) return [];
  return ctx.db
    .select({
      id: entries.id,
      feedId: entries.feedId,
      url: entries.url,
      contentHash: entries.contentHash,
      sanitizerVersion: entries.sanitizerVersion,
      sourceSummaryHtml: entries.sourceSummaryHtml,
      sourceContentHtml: entries.sourceContentHtml,
      summaryHtml: entries.summaryHtml,
      contentHtml: entries.contentHtml,
      extractedHtml: entries.extractedHtml,
      extractionStatus: entries.extractionStatus,
      extractorVersion: entries.extractorVersion,
      publishedAt: entries.publishedAt,
      subscriberCount: feeds.subscriberCount,
      snapshotKey: entries.snapshotKey,
      lang: entries.lang,
      fullTextMode: feeds.fullTextMode,
    })
    .from(entries)
    .innerJoin(feeds, eq(feeds.id, entries.feedId))
    .where(inArray(entries.id, entryIds))
    .orderBy(asc(entries.id));
}

/** One outbound link for `entry_links` (the link graph, hook 2). */
export interface LinkRecord {
  normalizedUrl: string;
  targetDomain: string;
  anchorText: string | null;
}

/** Text indexed per part, at most; beyond it a long article adds little to finding it. */
export const SEARCH_TEXT_LIMIT = 100_000;

/** The entry's text-search configuration: English stems for English (or unknown) text. */
const SEARCH_CONFIG = sql`(case when ${entries.lang} is null or lower(${entries.lang}) like 'en%'
  then ${SEARCH_CONFIGS.english} else ${SEARCH_CONFIGS.simple} end)::regconfig`;

/**
 * The weighted search vector (title A, summary B, body C) for the row being updated; the
 * title and language are read from the row itself.
 */
function searchVector(summary: string, body: string): SQL {
  return sql`setweight(to_tsvector(${SEARCH_CONFIG}, coalesce(${entries.title}, '')), 'A')
    || setweight(to_tsvector(${SEARCH_CONFIG}, ${summary.slice(0, SEARCH_TEXT_LIMIT)}), 'B')
    || setweight(to_tsvector(${SEARCH_CONFIG}, ${body.slice(0, SEARCH_TEXT_LIMIT)}), 'C')`;
}

export interface SanitizedEntry {
  entryId: number;
  /** The source version that was sanitized; a newer ingest in between makes this stale. */
  contentHash: string;
  sanitizerVersion: number;
  summaryHtml: string | null;
  contentHtml: string | null;
  /** Re-sanitized full text when the entry already had one (version bumps). */
  extractedHtml?: string | null;
  wordCount: number;
  removalReport: EntryRemovalReport;
  links: LinkRecord[];
  /** Queue a full-text fetch in the same transaction. */
  requestExtraction: boolean;
  /**
   * Plain text for search: the summary, and the best body available (full text if the
   * entry has it, else the feed's content).
   */
  searchText: { summary: string; body: string };
}

const LINK_CHUNK = 500;

async function insertLinks(
  tx: Pick<CoreContext['db'], 'insert'>,
  entryId: number,
  links: LinkRecord[],
): Promise<void> {
  for (let i = 0; i < links.length; i += LINK_CHUNK) {
    await tx
      .insert(entryLinks)
      .values(links.slice(i, i + LINK_CHUNK).map((link) => ({ entryId, ...link })))
      .onConflictDoNothing();
  }
}

/**
 * Stores sanitized output, replaces the entry's link rows, and optionally queues a
 * full-text fetch, all in one transaction. Returns `stale` without writing when the entry's
 * source changed since it was read (that change queued its own job).
 */
export async function saveSanitizedEntry(
  ctx: CoreContext,
  s: SanitizedEntry,
): Promise<'saved' | 'stale'> {
  return ctx.db.transaction(async (tx) => {
    const updated = await tx
      .update(entries)
      .set({
        summaryHtml: s.summaryHtml,
        contentHtml: s.contentHtml,
        sanitizerVersion: s.sanitizerVersion,
        wordCount: s.wordCount,
        removalReport: s.removalReport,
        searchVector: searchVector(s.searchText.summary, s.searchText.body),
        ...(s.extractedHtml !== undefined ? { extractedHtml: s.extractedHtml } : {}),
      })
      .where(and(eq(entries.id, s.entryId), eq(entries.contentHash, s.contentHash)))
      .returning({ id: entries.id });
    if (updated.length === 0) return 'stale';

    // Replacing (not appending) keeps reprocessing free of duplicates.
    await tx.delete(entryLinks).where(eq(entryLinks.entryId, s.entryId));
    await insertLinks(tx, s.entryId, s.links);

    if (s.requestExtraction) {
      const now = ctx.clock.now();
      await tx.insert(outbox).values({
        topic: ENTRY_EXTRACT_TOPIC,
        payload: { entryId: s.entryId },
        createdAt: now,
        availableAt: now,
      });
    }
    return 'saved';
  });
}

/**
 * Marks a picture found on the article's page rather than in its feed, so a feed update
 * doesn't remove it and the feed's own picture is preferred.
 */
export const PAGE_IMAGE_TYPE = 'image/*; from=page';

export interface ExtractionRecord {
  entryId: number;
  status: ExtractionStatus;
  extractorVersion: number;
  /** Only for `ok`: a failed retry never erases an earlier good extraction. */
  extractedHtml?: string;
  wordCount?: number;
  lang?: string | null;
  links?: LinkRecord[];
  snapshotKey?: string | null;
  /** The cover photo the page names for itself. */
  pageImage?: string | null;
  /** Plain text of the full article, which replaces the body part of the search vector. */
  text?: string;
}

/** Records a full-text attempt. Links from the article are added to the entry's graph. */
export async function saveExtraction(ctx: CoreContext, r: ExtractionRecord): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const ok = r.status === 'ok' && r.extractedHtml !== undefined;
    await tx
      .update(entries)
      .set({
        extractionStatus: r.status,
        extractorVersion: r.extractorVersion,
        extractedAt: ctx.clock.now(),
        ...(r.snapshotKey !== undefined ? { snapshotKey: r.snapshotKey } : {}),
        ...(ok
          ? {
              extractedHtml: r.extractedHtml,
              wordCount: sql`greatest(coalesce(${entries.wordCount}, 0), ${r.wordCount ?? 0})`,
              ...(r.lang ? { lang: sql`coalesce(${entries.lang}, ${r.lang})` } : {}),
              // Keep the title and summary parts; the article replaces the feed's body text.
              ...(r.text !== undefined
                ? {
                    searchVector: sql`ts_filter(coalesce(${entries.searchVector}, ''::tsvector), '{a,b}')
                      || setweight(to_tsvector(${SEARCH_CONFIG}, ${r.text.slice(0, SEARCH_TEXT_LIMIT)}), 'C')`,
                  }
                : {}),
            }
          : {}),
      })
      .where(eq(entries.id, r.entryId));
    if (ok && r.links) await insertLinks(tx, r.entryId, r.links);
    if (r.pageImage) {
      await tx
        .delete(entryEnclosures)
        .where(
          and(
            eq(entryEnclosures.entryId, r.entryId),
            eq(entryEnclosures.mimeType, PAGE_IMAGE_TYPE),
          ),
        );
      await tx
        .insert(entryEnclosures)
        .values({ entryId: r.entryId, url: r.pageImage, mimeType: PAGE_IMAGE_TYPE });
    }
  });
}

export interface StaleQuery {
  /** Entries below this version are returned. */
  version: number;
  /** Keyset pagination: only ids greater than this. */
  afterId?: number;
  limit: number;
  feedId?: number;
}

/** Entries sanitized by an older version (or never): the reprocess sweep's work list. */
export async function findEntriesToResanitize(ctx: CoreContext, q: StaleQuery): Promise<number[]> {
  const rows = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(
      and(
        lt(entries.sanitizerVersion, q.version),
        gt(entries.id, q.afterId ?? 0),
        q.feedId === undefined ? undefined : eq(entries.feedId, q.feedId),
      ),
    )
    .orderBy(asc(entries.id))
    .limit(q.limit);
  return rows.map((r) => r.id);
}

/** Pages read by an older extractor that still have a snapshot to redo from. */
export async function findExtractionsToRedo(ctx: CoreContext, q: StaleQuery): Promise<number[]> {
  const rows = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(
      and(
        inArray(entries.extractionStatus, ['ok', 'empty', 'paywalled']),
        lt(entries.extractorVersion, q.version),
        sql`${entries.snapshotKey} is not null`,
        gt(entries.id, q.afterId ?? 0),
        q.feedId === undefined ? undefined : eq(entries.feedId, q.feedId),
      ),
    )
    .orderBy(asc(entries.id))
    .limit(q.limit);
  return rows.map((r) => r.id);
}

/** How many entries still wait for the current sanitizer (a metric). */
export async function sanitizeBacklog(ctx: CoreContext, version: number): Promise<number> {
  const [row] = await ctx.db
    .select({ n: sql<number>`count(*)::int` })
    .from(entries)
    .where(lt(entries.sanitizerVersion, version));
  return row?.n ?? 0;
}
