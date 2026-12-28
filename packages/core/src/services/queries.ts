/**
 * Read-only views of user state. The SQL must agree with core/read-state.ts; the
 * database-backed property test checks it against the simple model.
 */
import { entries, entryUserState, subscriptions } from '@colophon/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';

export interface EntryState {
  entryId: number;
  read: boolean;
  starred: boolean;
  saved: boolean;
}

/**
 * The user's state for the given entries. Entries from feeds the user does not follow are
 * omitted, never revealed.
 */
export async function getEntryStates(
  db: CoreContext['db'],
  userId: string,
  entryIds: number[],
): Promise<EntryState[]> {
  if (entryIds.length === 0) return [];
  const rows = await db
    .select({
      entryId: entries.id,
      // Mirrors isRead(): an exception wins, otherwise the watermark decides.
      read: sql<boolean>`coalesce(${entryUserState.readOverride}, ${entries.id} <= ${subscriptions.readWatermarkEntryId})`,
      starred: sql<boolean>`${entryUserState.starredAt} is not null`,
      saved: sql<boolean>`${entryUserState.savedAt} is not null`,
    })
    .from(entries)
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.feedId, entries.feedId), eq(subscriptions.userId, userId)),
    )
    .leftJoin(
      entryUserState,
      and(eq(entryUserState.entryId, entries.id), eq(entryUserState.userId, userId)),
    )
    .where(inArray(entries.id, [...new Set(entryIds)]))
    .orderBy(entries.id);
  return rows;
}

/** Number of unread entries in one of the user's subscriptions. */
export async function countUnread(
  db: CoreContext['db'],
  userId: string,
  subscriptionId: string,
): Promise<number> {
  const sub = await db.query.subscriptions.findFirst({
    where: and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)),
  });
  if (!sub) throw new DomainError('not_found', 'Subscription not found.');
  // Entries above the watermark, minus those read ahead of it, plus those marked unread
  // below it. Uses the (feed_id, id) index and only the sparse exception rows.
  const result = await db.execute<{ n: string }>(sql`
    select
      (select count(*) from ${entries} e
        where e.feed_id = ${sub.feedId} and e.id > ${sub.readWatermarkEntryId})
      - (select count(*) from ${entryUserState} u join ${entries} e on e.id = u.entry_id
        where u.user_id = ${userId} and e.feed_id = ${sub.feedId}
          and e.id > ${sub.readWatermarkEntryId} and u.read_override = true)
      + (select count(*) from ${entryUserState} u join ${entries} e on e.id = u.entry_id
        where u.user_id = ${userId} and e.feed_id = ${sub.feedId}
          and e.id <= ${sub.readWatermarkEntryId} and u.read_override = false)
      as n`);
  return Number(result.rows[0]?.n ?? 0);
}
