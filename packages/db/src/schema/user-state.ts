import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './accounts';
import { bigintRef, tstz } from './columns';
import { entries } from './entries';

/**
 * Per-user, per-entry state. Rows exist only where something differs from the default:
 * a read exception, a star, a save, or resurfacing. Never one row per user per entry.
 */
export const entryUserState = pgTable(
  'entry_user_state',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entryId: bigintRef('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    /** Read exception relative to the subscription watermark (see core/read-state.ts). */
    readOverride: boolean('read_override'),
    starredAt: tstz('starred_at'),
    savedAt: tstz('saved_at'),
    resurfaceAt: tstz('resurface_at'),
    resurfaceCount: integer('resurface_count').notNull().default(0),
    lastResurfacedAt: tstz('last_resurfaced_at'),
    updatedAt: tstz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entryId] }),
    // Cascades and joins from entries.
    index('entry_user_state_entry_idx').on(t.entryId),
    // Partial indexes keep the Starred, Saved, and Resurfaced views fast and small.
    index('entry_user_state_starred_idx')
      .on(t.userId, t.starredAt.desc())
      .where(sql`${t.starredAt} is not null`),
    index('entry_user_state_saved_idx')
      .on(t.userId, t.savedAt.desc())
      .where(sql`${t.savedAt} is not null`),
    index('entry_user_state_resurface_idx')
      .on(t.userId, t.resurfaceAt)
      .where(sql`${t.resurfaceAt} is not null`),
  ],
);

/** "Since you last looked" dividers, one per user per view, synced across devices. */
export const userViewMarkers = pgTable(
  'user_view_markers',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** e.g. `all`, `folder:<uuid>`, `subscription:<uuid>`, `smart:<uuid>`. */
    viewKey: text('view_key').notNull(),
    lastSeenEntryId: bigintRef('last_seen_entry_id').notNull(),
    updatedAt: tstz('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.viewKey] })],
);
