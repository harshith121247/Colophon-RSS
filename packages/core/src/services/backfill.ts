import { entries } from '@colophon/db';
import { desc, eq } from 'drizzle-orm';
import type { Transaction } from '@colophon/db';
import type { CoreContext } from '../context';

/** A new subscriber sees this many of the feed's latest entries as unread (ADR 0011). */
export const BACKFILL_UNREAD = 10;

/**
 * The watermark that leaves only the newest BACKFILL_UNREAD entries of a feed unread: the
 * id of the entry just below them, or 0 when the feed has no more than that.
 */
export async function backfillWatermark(
  db: Transaction | CoreContext['db'],
  feedId: number,
): Promise<number> {
  const [below] = await db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.feedId, feedId))
    .orderBy(desc(entries.id))
    .offset(BACKFILL_UNREAD)
    .limit(1);
  return below?.id ?? 0;
}
