import { z } from 'zod';

/**
 * The single source of truth for queue and job names and job payloads (CLAUDE.md §6).
 * Shared because the scheduler enqueues and the worker consumes.
 */
export const QUEUES = {
  /** Housekeeping and health jobs. */
  system: 'system',
  /** One job per claimed feed. */
  fetch: 'fetch',
  /** Parse a fetched document and ingest its entries (from the outbox). */
  process: 'process',
  /** Sanitize newly ingested (or outdated) entries, de-track links, build the link graph. */
  content: 'content',
  /** Fetch whole articles for teaser feeds and extract them (network-bound, polite). */
  extract: 'extract',
  /** Periodic upkeep: audience refresh, retention, the reprocess sweep, feed merges. */
  maintenance: 'maintenance',
  /** OPML imports, one job per upload (from the outbox). */
  import: 'import',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const JOBS = {
  system: {
    /** Does nothing; proves the queue round-trip works end to end. */
    noop: 'noop',
  },
  fetch: {
    feed: 'feed',
  },
  process: {
    parseFeed: 'parse-feed',
  },
  content: {
    sanitize: 'sanitize',
  },
  extract: {
    article: 'article',
  },
  maintenance: {
    refreshAudience: 'refresh-audience',
    pruneRawPayloads: 'prune-raw-payloads',
    reprocessContent: 'reprocess-content',
    mergeDuplicateFeeds: 'merge-duplicate-feeds',
    findSiteIcons: 'find-site-icons',
    keepCatalogReady: 'keep-catalog-ready',
    rollUpReading: 'roll-up-reading',
    cleanUp: 'clean-up',
    checkHealth: 'check-health',
    scheduleOldSaved: 'schedule-old-saved',
  },
  import: {
    opml: 'opml',
  },
} as const;

/** Payload of a fetch job: everything the worker needs without re-reading the feed. */
export const fetchJobSchema = z.object({
  feedId: z.number().int().positive(),
  claimToken: z.uuid(),
  fetchUrl: z.string().min(1),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  bodyHash: z.string().nullable(),
  subscriberCount: z.number().int().min(0),
});
export type FetchJob = z.infer<typeof fetchJobSchema>;

/**
 * Deterministic: the same claim always produces the same job, so a retried enqueue can
 * never create a duplicate, and a new claim always produces a new job. (Dashes, not
 * colons: BullMQ reserves `:` in custom job IDs.)
 */
export function fetchJobId(feedId: number, claimToken: string): string {
  return `fetch-${String(feedId)}-${claimToken}`;
}

/** Payload of a parse job, relayed from a `feed.fetched` outbox row. */
export const processJobSchema = z.object({
  outboxId: z.number().int().positive(),
  feedId: z.number().int().positive(),
  fetchedAt: z.iso.datetime(),
  rawObjectKey: z.string().min(1),
  contentType: z.string().nullable(),
  finalUrl: z.string().min(1),
});
export type ProcessJob = z.infer<typeof processJobSchema>;

/** One outbox row → at most one job, however often the relay retries. */
export function outboxJobId(outboxId: number): string {
  return `outbox-${String(outboxId)}`;
}

/** Payload of a content job: entries from one ingest, or a reprocess batch. */
export const contentJobSchema = z.object({
  entryIds: z.array(z.number().int().positive()).min(1).max(1000),
  /** Re-sanitize even entries already at the current version (the reprocess command). */
  force: z.boolean().default(false),
});
export type ContentJob = z.infer<typeof contentJobSchema>;

/** Payload of an extraction job. */
export const extractJobSchema = z.object({
  entryId: z.number().int().positive(),
  /** Redo from the stored page snapshot (extractor upgrades) instead of visiting the site. */
  fromSnapshot: z.boolean().default(false),
});
export type ExtractJob = z.infer<typeof extractJobSchema>;

/** A reprocess batch is identified by its range and the version it brings entries to. */
export function reprocessJobId(
  kind: 'content' | 'extract',
  firstId: number,
  lastId: number,
  version: number,
): string {
  return `reprocess-${kind}-v${String(version)}-${String(firstId)}-${String(lastId)}`;
}

/** Payload of an import job, relayed from an `import.requested` outbox row. */
export const importJobSchema = z.object({ importId: z.uuid() });
export type ImportJob = z.infer<typeof importJobSchema>;
