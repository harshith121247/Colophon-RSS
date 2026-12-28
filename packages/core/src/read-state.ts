/**
 * Sparse read state (CLAUDE.md §5, ADR 0005).
 *
 * Each subscription stores a watermark: every entry with `id <= watermark` counts as read.
 * Exceptions live in `entry_user_state.read_override`:
 *   - `false` on an entry at or below the watermark → unread after all
 *   - `true`  on an entry above the watermark        → read ahead of the watermark
 *   - `null`  → no exception; the watermark decides
 *
 * These functions are the single definition of that rule. SQL queries must agree with
 * them; the property tests prove it.
 */

/** A read exception: `true` = read, `false` = unread, `null` = follow the watermark. */
export type ReadOverride = boolean | null;

/** Whether an entry is read, given its subscription watermark and any exception. */
export function isRead(entryId: number, watermark: number, override: ReadOverride): boolean {
  if (override !== null) return override;
  return entryId <= watermark;
}

/** The exception to store so that `entryId` becomes read. Never stores a redundant one. */
export function overrideForMarkRead(entryId: number, watermark: number): ReadOverride {
  return entryId <= watermark ? null : true;
}

/** The exception to store so that `entryId` becomes unread. Never stores a redundant one. */
export function overrideForMarkUnread(entryId: number, watermark: number): ReadOverride {
  return entryId <= watermark ? false : null;
}

/**
 * New watermark for "mark all read up to `upTo`". Watermarks only move forward, so marking
 * an older range read never makes newer entries unread.
 *
 * Callers must clear exceptions at or below **`upTo`**, not at or below the returned
 * watermark: an "unread" exception between `upTo` and an already-higher watermark was not
 * part of the range being marked and must survive (found by the property test).
 */
export function watermarkForMarkAllRead(current: number, upTo: number): number {
  return Math.max(current, upTo);
}
