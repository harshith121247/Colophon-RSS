import { sql } from 'drizzle-orm';
import {
  check,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './accounts';
import { bigintIdentityPk, timestamps, tstz, uuidPk } from './columns';

/**
 * Transactional outbox: work for background stages is recorded in the same transaction as
 * the change that caused it, then relayed to the queue (CLAUDE.md §5).
 */
export const outbox = pgTable(
  'outbox',
  {
    id: bigintIdentityPk(),
    topic: text('topic').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: tstz('created_at').notNull(),
    availableAt: tstz('available_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: tstz('processed_at'),
  },
  (t) => [
    // The relay only ever scans pending rows.
    index('outbox_pending_idx')
      .on(t.availableAt)
      .where(sql`${t.processedAt} is null`),
  ],
);

/** Per-user quota counters per period (Phase 2). */
export const quotaUsage = pgTable(
  'quota_usage',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    quota: text('quota').notNull(),
    periodStart: tstz('period_start').notNull(),
    used: bigint('used', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.quota, t.periodStart] })],
);

/** Every AI call, recorded before returning (CLAUDE.md §5; used from Phase 11). */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: bigintIdentityPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    feature: text('feature').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    /** Estimated cost in millionths of a US dollar. */
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
    createdAt: tstz('created_at').notNull(),
  },
  (t) => [index('ai_usage_user_created_idx').on(t.userId, t.createdAt)],
);

/** Progress of OPML imports and other long-running user jobs (Phase 6). */
export const importJobs = pgTable(
  'import_jobs',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ImportKind>().notNull(),
    status: text('status').$type<ImportStatus>().notNull().default('pending'),
    total: integer('total').notNull().default(0),
    processed: integer('processed').notNull().default(0),
    added: integer('added').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    /** The feeds to import, parsed when the file was uploaded (Phase 6, ADR 0011). */
    items: jsonb('items').$type<ImportItem[]>().notNull().default([]),
    /** Per-line problems, shown to the user when the import finishes. */
    report: jsonb('report').$type<ImportReportLine[]>().notNull().default([]),
    finishedAt: tstz('finished_at'),
    ...timestamps,
  },
  (t) => [
    index('import_jobs_user_idx').on(t.userId, t.createdAt.desc()),
    check('import_jobs_status_check', sql`${t.status} in ('pending', 'running', 'done', 'failed')`),
  ],
);

export type ImportKind = 'opml';
export type ImportStatus = 'pending' | 'running' | 'done' | 'failed';

/** One feed from an uploaded OPML file. */
export interface ImportItem {
  title: string | null;
  /** The feed address, or null when the file only gives the website (found by discovery). */
  xmlUrl: string | null;
  htmlUrl: string | null;
  /** Folder path from the file: none, a folder, or a folder and its subfolder. */
  folders: string[];
}

/** What happened to one line of the import that didn't simply work. */
export interface ImportReportLine {
  title: string | null;
  url: string | null;
  outcome: 'skipped' | 'failed';
  reason: string;
}
