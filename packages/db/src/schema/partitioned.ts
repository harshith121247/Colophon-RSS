import { sql } from 'drizzle-orm';
/**
 * Tables partitioned by month. drizzle-kit cannot create partitioned tables, so these are
 * created by the hand-written migration `0001_partitioned_tables.sql` and declared here
 * only so queries are typed. Keep both in sync; the schema snapshot test catches drift.
 */
import { index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './accounts';
import { bigintRef, tstz } from './columns';
import { feeds } from './feeds';

/**
 * Hook 1, the event log: every user-state change, written in the same transaction as the
 * change (CLAUDE.md §5). Append-only; undo appends compensating events.
 */
export const userEvents = pgTable(
  'user_events',
  {
    id: bigintRef('id').generatedAlwaysAsIdentity().notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Events from one user action (e.g. "mark 300 read") share a group, undone together. */
    groupId: uuid('group_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    source: text('source').notNull(),
    /** Set on compensating events: the group this one undoes. */
    undoesGroupId: uuid('undoes_group_id'),
    occurredAt: tstz('occurred_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.occurredAt] }),
    index('user_events_user_time_idx').on(t.userId, t.occurredAt.desc()),
    index('user_events_group_idx').on(t.groupId),
    // Undo checks whether a group was already undone (migration 0006, hand-written).
    index('user_events_undoes_idx')
      .on(t.undoesGroupId)
      .where(sql`${t.undoesGroupId} is not null`),
  ],
);

/** One row per fetch attempt (Phase 3). The raw body lives in object storage. */
export const fetchLog = pgTable(
  'fetch_log',
  {
    id: bigintRef('id').generatedAlwaysAsIdentity().notNull(),
    feedId: bigintRef('feed_id')
      .notNull()
      .references(() => feeds.id, { onDelete: 'cascade' }),
    fetchedAt: tstz('fetched_at').notNull(),
    /** `ok`, `not_modified`, or `error`. */
    result: text('result').notNull(),
    statusCode: integer('status_code'),
    errorClass: text('error_class'),
    durationMs: integer('duration_ms'),
    bytes: integer('bytes'),
    etag: text('etag'),
    lastModified: text('last_modified'),
    /** Object-storage key of the raw response body (hook 3). */
    rawObjectKey: text('raw_object_key'),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.fetchedAt] }),
    index('fetch_log_feed_time_idx').on(t.feedId, t.fetchedAt.desc()),
  ],
);
