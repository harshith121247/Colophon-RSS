import { feeds } from '@colophon/db';
import { inArray, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';

const DAY_MS = 86_400_000;
/** Websites change their icon rarely. */
export const ICON_RECHECK_DAYS = 30;

export interface SiteToCheck {
  siteUrl: string;
  /** Every followed feed of that website; they share one visit. */
  feedIds: number[];
}

/**
 * Followed websites (and those `offered` in the catalog, by feed address) whose icon was never looked for, or not for a month; newest feeds first,
 * so a feed someone just added gets its icon soon. Reads the whole feeds table (tens of
 * thousands of short rows, once a minute), which needs no index of its own.
 */
export async function sitesWantingIcons(
  ctx: CoreContext,
  limit: number,
  offered: string[] = [],
): Promise<SiteToCheck[]> {
  const before = new Date(ctx.clock.nowMs() - ICON_RECHECK_DAYS * DAY_MS).toISOString();
  const { rows } = await ctx.db.execute<{ siteUrl: string; feedIds: (string | number)[] }>(sql`
    select f.site_url as "siteUrl", array_agg(f.id) as "feedIds"
    from feeds f
    where f.site_url is not null
      and (f.site_icon_checked_at is null or f.site_icon_checked_at < ${before})
      and (exists (select 1 from subscriptions s where s.feed_id = f.id)
        or f.url = any(${sql.param(offered)}::text[]))
    group by f.site_url
    order by max(f.id) desc
    limit ${limit}`);
  return rows.map((r) => ({ siteUrl: r.siteUrl, feedIds: r.feedIds.map(Number) }));
}

/**
 * Records a visit. `unreachable` keeps whatever icon we had and looks again tomorrow; a
 * website that answered but has no icon we can show waits the usual month.
 */
export async function saveSiteIcon(
  ctx: CoreContext,
  feedIds: number[],
  result: { iconUrl: string | null } | 'unreachable',
): Promise<void> {
  if (feedIds.length === 0) return;
  const now = ctx.clock.nowMs();
  await ctx.db
    .update(feeds)
    .set(
      result === 'unreachable'
        ? { siteIconCheckedAt: new Date(now - (ICON_RECHECK_DAYS - 1) * DAY_MS) }
        : { siteIconUrl: result.iconUrl, siteIconCheckedAt: new Date(now) },
    )
    .where(inArray(feeds.id, feedIds));
}
