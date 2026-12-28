/**
 * "Since you last looked" dividers, one per view, synced across a user's devices. A marker
 * only moves forward, so a device showing an older list can't pull it back. Markers are
 * reading position, not state, so they record no events and aren't undone.
 */
import { userViewMarkers } from '@colophon/db';
import { isViewKey } from '@colophon/query-lang';
import { eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';

/** View keys are defined once, in query-lang (`all`, `folder:<uuid>`, …). */
export function assertViewKey(viewKey: string): void {
  if (!isViewKey(viewKey)) throw new DomainError('invalid', 'Unknown view.');
}

export async function getMarkers(
  db: CoreContext['db'],
  userId: string,
): Promise<Record<string, number>> {
  const rows = await db
    .select({ viewKey: userViewMarkers.viewKey, lastSeen: userViewMarkers.lastSeenEntryId })
    .from(userViewMarkers)
    .where(eq(userViewMarkers.userId, userId));
  return Object.fromEntries(rows.map((r) => [r.viewKey, r.lastSeen]));
}

/** Moves a view's marker forward to `lastSeenEntryId`; returns the marker now stored. */
export async function setMarker(
  ctx: CoreContext,
  userId: string,
  viewKey: string,
  lastSeenEntryId: number,
) {
  assertViewKey(viewKey);
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(userViewMarkers)
    .values({ userId, viewKey, lastSeenEntryId, updatedAt: now })
    .onConflictDoUpdate({
      target: [userViewMarkers.userId, userViewMarkers.viewKey],
      set: {
        lastSeenEntryId: sql`greatest(${userViewMarkers.lastSeenEntryId}, excluded.last_seen_entry_id)`,
        updatedAt: now,
      },
    })
    .returning({ lastSeen: userViewMarkers.lastSeenEntryId });
  return row?.lastSeen ?? lastSeenEntryId;
}
