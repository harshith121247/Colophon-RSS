import { bigint, customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Timestamps are always `timestamptz`, stored in UTC (CLAUDE.md §6). */
export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** `created_at` / `updated_at`. Code sets them from the injected Clock; defaults are a backstop. */
export const timestamps = {
  createdAt: tstz('created_at').notNull().defaultNow(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
};

/** User-facing IDs are app-generated UUIDv7 (ADR 0005); there is no database default. */
export const uuidPk = () => uuid('id').primaryKey();

/** Internal, monotonically increasing IDs. `mode: 'number'` is exact up to 2^53. */
export const bigintIdentityPk = () =>
  bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();

export const bigintRef = (name: string) => bigint(name, { mode: 'number' });

/** Postgres full-text search vector (filled in Phase 7). */
export const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
