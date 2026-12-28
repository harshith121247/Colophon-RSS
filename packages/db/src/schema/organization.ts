import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './accounts';
import { bigintRef, timestamps, tstz, uuidPk } from './columns';
import { entries } from './entries';
import { feeds } from './feeds';

/** Shape of `folders.delivery_schedule` (hook 4). Validated in core; null until Editions. */
export interface DeliverySchedule {
  timezone: string;
  /** ISO weekdays 1–7 (Monday = 1). */
  days: number[];
  /** Local times, "HH:MM". */
  times: string[];
}

/** Folders nest one level deep (enforced in core). */
export const folders = pgTable(
  'folders',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references((): AnyPgColumn => folders.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    deliverySchedule: jsonb('delivery_schedule').$type<DeliverySchedule>(),
    ...timestamps,
  },
  (t) => [
    // Folder names are unique per parent (root counts as one parent), ignoring case.
    uniqueIndex('folders_user_parent_name_uq').on(
      t.userId,
      sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`lower(${t.name})`,
    ),
    index('folders_parent_id_idx').on(t.parentId),
  ],
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    feedId: bigintRef('feed_id')
      .notNull()
      .references(() => feeds.id, { onDelete: 'cascade' }),
    folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    customTitle: text('custom_title'),
    /** Every entry of this feed with id <= this value is read, unless an exception says otherwise. */
    readWatermarkEntryId: bigintRef('read_watermark_entry_id').notNull().default(0),
    /** Trial subscriptions (v1.x). */
    trialUntil: tstz('trial_until'),
    /** "Keep it": not suggested for tidying before this (ADR 0017). */
    tidySnoozedUntil: tstz('tidy_snoozed_until'),
    ...timestamps,
  },
  (t) => [
    unique('subscriptions_user_feed_uq').on(t.userId, t.feedId),
    // Subscriber counts and "who follows this feed" go by feed.
    index('subscriptions_feed_id_idx').on(t.feedId),
    index('subscriptions_folder_id_idx').on(t.folderId),
  ],
);

/**
 * How much of a followed feed the reader opens, over the last 90 days. Derived: a nightly job
 * rebuilds it from the event log (ADR 0017), so nothing here is lost by deleting it.
 */
export const subscriptionStats = pgTable('subscription_stats', {
  subscriptionId: uuid('subscription_id')
    .primaryKey()
    .references(() => subscriptions.id, { onDelete: 'cascade' }),
  received: integer('received').notNull(),
  opened: integer('opened').notNull(),
  starred: integer('starred').notNull(),
  lastOpenedAt: tstz('last_opened_at'),
  computedAt: tstz('computed_at').notNull(),
});

export const tags = pgTable(
  'tags',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tags_user_name_uq').on(t.userId, sql`lower(${t.name})`)],
);

export const entryTags = pgTable(
  'entry_tags',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entryId, t.tagId] }),
    index('entry_tags_tag_id_idx').on(t.tagId),
    index('entry_tags_entry_id_idx').on(t.entryId),
  ],
);

/** Saved queries in the query language (Phase 7). */
export const smartFolders = pgTable(
  'smart_folders',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    query: text('query').notNull(),
    position: integer('position').notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex('smart_folders_user_name_uq').on(t.userId, sql`lower(${t.name})`)],
);
