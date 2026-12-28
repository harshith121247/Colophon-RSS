import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { bigintIdentityPk, bigintRef, tsvector, tstz } from './columns';
import { feeds } from './feeds';

/**
 * Articles. Global, like feeds. `id` increases monotonically and is the ordering key for
 * read watermarks (CLAUDE.md §5).
 */
export const entries = pgTable(
  'entries',
  {
    id: bigintIdentityPk(),
    feedId: bigintRef('feed_id')
      .notNull()
      .references(() => feeds.id, { onDelete: 'cascade' }),
    /** Stable per-feed identity: GUID → canonical URL → hash of title + date (Phase 4). */
    identityKey: text('identity_key').notNull(),
    guid: text('guid'),
    url: text('url'),
    canonicalUrl: text('canonical_url'),
    title: text('title'),
    author: text('author'),

    /**
     * HTML exactly as the feed sent it (relative links made absolute). Never shown to anyone:
     * Phase 5 sanitizes it into `summary_html` / `content_html`, and can redo that for every
     * entry when the sanitizer improves, long after raw payloads have expired.
     */
    sourceSummaryHtml: text('source_summary_html'),
    sourceContentHtml: text('source_content_html'),
    // Sanitized content (Phase 5). `sanitizer_version` 0 means "not sanitized yet".
    summaryHtml: text('summary_html'),
    contentHtml: text('content_html'),
    sanitizerVersion: integer('sanitizer_version').notNull().default(0),
    /** What the sanitizer removed (trackers, unwrapped links, …), shown as "what we removed". */
    removalReport: jsonb('removal_report').$type<EntryRemovalReport>(),
    extractedHtml: text('extracted_html'),
    extractorVersion: integer('extractor_version'),
    /** Outcome of the last full-text attempt; null when never attempted (ADR 0010). */
    extractionStatus: text('extraction_status').$type<ExtractionStatus>(),
    extractedAt: tstz('extracted_at'),
    /** Object-storage key of the fetched article page, kept so a better extractor can re-run. */
    snapshotKey: text('snapshot_key'),
    /** Hash of the normalized content; a change means a new revision. */
    contentHash: text('content_hash').notNull(),

    wordCount: integer('word_count'),
    lang: text('lang'),
    publishedAt: tstz('published_at'),
    /** True when the feed gave no usable date (or a future one) and we chose it. */
    publishedAtEstimated: boolean('published_at_estimated').notNull().default(false),
    ingestedAt: tstz('ingested_at').notNull(),
    updatedAt: tstz('updated_at').notNull(),

    /** Weighted full-text vector (title A, summary B, content C), maintained from Phase 7. */
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    unique('entries_feed_identity_uq').on(t.feedId, t.identityKey),
    // Timelines and unread counts walk a feed's entries newest first.
    index('entries_feed_id_desc_idx').on(t.feedId, t.id.desc()),
    // Backlinks and cross-feed dedup look entries up by canonical URL.
    index('entries_canonical_url_idx').on(t.canonicalUrl),
    // Retention removes old, unsaved entries by ingest time.
    index('entries_ingested_at_idx').on(t.ingestedAt),
    index('entries_search_idx').using('gin', t.searchVector),
    // title:… and the typo-tolerant second try both match titles by trigrams (pg_trgm).
    index('entries_title_trgm_idx').using('gin', t.title.op('gin_trgm_ops')),
    // The reprocess sweep finds entries sanitized by an older version.
    index('entries_sanitizer_version_idx').on(t.sanitizerVersion),
    check(
      'entries_extraction_status_check',
      sql`${t.extractionStatus} in ('ok', 'empty', 'paywalled', 'failed', 'skipped')`,
    ),
  ],
);

export const EXTRACTION_STATUSES = ['ok', 'empty', 'paywalled', 'failed', 'skipped'] as const;
export type ExtractionStatus = (typeof EXTRACTION_STATUSES)[number];

/** Counts from the sanitizer's removal report (`@colophon/content` RemovalReport). */
export interface EntryRemovalReport {
  elementsRemoved: number;
  trackersRemoved: number;
  linksDecloaked: number;
  paramsStripped: number;
  embedsBlocked: number;
}

/** Every content change to an entry, by content hash (hook 3). */
export const entryRevisions = pgTable(
  'entry_revisions',
  {
    id: bigintIdentityPk(),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    contentHash: text('content_hash').notNull(),
    title: text('title'),
    contentHtml: text('content_html'),
    detectedAt: tstz('detected_at').notNull(),
  },
  (t) => [index('entry_revisions_entry_idx').on(t.entryId, t.detectedAt)],
);

/** Podcast/media attachments. */
export const entryEnclosures = pgTable(
  'entry_enclosures',
  {
    id: bigintIdentityPk(),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    mimeType: text('mime_type'),
    lengthBytes: bigint('length_bytes', { mode: 'number' }),
    durationSeconds: integer('duration_seconds'),
  },
  (t) => [index('entry_enclosures_entry_idx').on(t.entryId)],
);

/** Outbound links found in an entry's sanitized content (hook 2: the link graph). */
export const entryLinks = pgTable(
  'entry_links',
  {
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    normalizedUrl: text('normalized_url').notNull(),
    /** Registrable domain of the target (e.g. example.co.uk), for "blogs your blogs cite". */
    targetDomain: text('target_domain').notNull(),
    anchorText: text('anchor_text'),
  },
  (t) => [
    primaryKey({ columns: [t.entryId, t.normalizedUrl] }),
    // Backlinks: "which entries link to this URL?"
    index('entry_links_url_idx').on(t.normalizedUrl),
    index('entry_links_domain_idx').on(t.targetDomain),
  ],
);
