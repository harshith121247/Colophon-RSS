/**
 * Saved articles come back for another look (ADR 0017). Saving sets the first date and keeping
 * one sets the next (entry-state.ts); this finds the ones that have no date yet.
 */
import { MAX_RETURNS } from '@colophon/contracts';
import { sql } from 'drizzle-orm';
import type { CoreContext } from '../context';

/** Older saved articles return this many a day, so nobody is met by a pile of them. */
export const OLD_SAVED_PER_DAY = 3;

/**
 * Gives a date to saved articles without one: saved before this existed, or while the reader had
 * it turned off. The latest saved come first, a few a day from tomorrow on.
 */
export async function scheduleOldSaved(ctx: Pick<CoreContext, 'db' | 'clock'>): Promise<number> {
  const now = ctx.clock.now().toISOString();
  const result = await ctx.db.execute(sql`
    with waiting as (
      select u.user_id, u.entry_id,
             row_number() over (partition by u.user_id order by u.saved_at desc, u.entry_id desc) as place
      from entry_user_state u join users p on p.id = u.user_id
      where u.saved_at is not null and u.resurface_at is null
        and u.resurface_count < ${MAX_RETURNS}
        and coalesce(p.preferences->>'returning', 'usual') <> 'never'
    )
    update entry_user_state u
    set resurface_at = ${now}::timestamptz
      + make_interval(days => (1 + (w.place - 1) / ${OLD_SAVED_PER_DAY}::int)::int)
    from waiting w
    where u.user_id = w.user_id and u.entry_id = w.entry_id`);
  return result.rowCount ?? 0;
}
