import { QuotaExceeded } from '@colophon/contracts';
import { subscriptions } from '@colophon/db';
import { SEARCH_CONFIGS } from '@colophon/query-lang';
import { and, count, eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';
import { findOrCreateFeed } from './feeds';
import { findOrCreateFolder, getOwnedFolder } from './folders';
import { subscribe, subscriptionLimit } from './subscriptions';
import { ENTRY_IMAGE } from './timeline';

export interface KnownFeed {
  feedId: number;
  iconUrl: string | null;
  /** Its feed fails for good or never worked; not worth offering. */
  broken: boolean;
}

/** What the platform knows about these addresses; ones never seen are simply missing. */
export async function knownFeeds(
  ctx: CoreContext,
  urls: string[],
): Promise<Map<string, KnownFeed>> {
  const { rows } = await ctx.db.execute<{
    url: string;
    id: string | number;
    icon: string | null;
    broken: boolean;
  }>(sql`
    select f.url, coalesce(t.id, f.id) as id,
           coalesce(t.site_icon_url, f.site_icon_url, t.icon_url, f.icon_url) as icon,
           (coalesce(t.health_state, f.health_state) = 'dead'
             or coalesce(t.consecutive_failures, f.consecutive_failures) >= 5
             or (coalesce(t.last_success_at, f.last_success_at) is null
               and coalesce(t.consecutive_failures, f.consecutive_failures) >= 2)) as broken
    from feeds f left join feeds t on t.id = f.merged_into_feed_id
    where f.url = any(${sql.param(urls)}::text[])`);
  return new Map(
    rows.map((r) => [r.url, { feedId: Number(r.id), iconUrl: r.icon, broken: r.broken }]),
  );
}

export interface Picture {
  image: string | null;
  attachedImage: string | null;
}

/**
 * Photos from the latest articles of some feeds, newest first and at most one per feed, so a
 * page can move on to the next when one doesn't load.
 */
export async function recentImages(
  ctx: CoreContext,
  feedIds: number[],
  limit = 6,
): Promise<Picture[]> {
  if (feedIds.length === 0) return [];
  const { rows } = await ctx.db.execute<{ image: string | null; attachedImage: string | null }>(sql`
    select p.image, p."attachedImage"
    from unnest(${sql.param(feedIds)}::bigint[]) as f(id)
    cross join lateral (
      select * from (
        select e.id, ${ENTRY_IMAGE}
        from (select * from entries where feed_id = f.id and sanitizer_version > 0
              order by id desc limit 5) e
      ) latest
      where latest.image is not null or latest."attachedImage" is not null
      order by latest.id desc limit 1
    ) p
    order by p.id desc
    limit ${limit}`);
  return rows.map(({ image, attachedImage }) => ({ image, attachedImage }));
}

/** Makes sure these feeds exist, so they are fetched before anyone picks them. */
export async function keepFeedsReady(ctx: CoreContext, urls: string[]): Promise<number> {
  const known = await knownFeeds(ctx, urls);
  const missing = urls.filter((url) => !known.has(url));
  for (const url of missing) await findOrCreateFeed(ctx, url);
  return missing.length;
}

/** How far back in each feed a word is looked for. */
const RECENT_PER_FEED = 60;

export interface FeedWritingAbout {
  feedId: number;
  /** The title of its newest article about it. */
  article: string;
}

/**
 * Which of these feeds wrote about all the given words lately, in a title or summary; the ones
 * that did so most come first. Reads a fixed number of articles per feed, so its cost depends
 * on the catalog's size and not on how common a word is.
 */
export async function feedsWritingAbout(
  ctx: Pick<CoreContext, 'db'>,
  options: { feedIds: number[]; words: string; limit: number },
): Promise<FeedWritingAbout[]> {
  const { feedIds, words, limit } = options;
  const part = (config: string) => sql`plainto_tsquery(${config}::regconfig, ${words})`;
  const query = sql`(${part(SEARCH_CONFIGS.english)} || ${part(SEARCH_CONFIGS.simple)})`;
  const { rows } = await ctx.db.execute<{ feedId: string | number; article: string }>(sql`
    select f.id as "feedId", (array_agg(x.title order by x.id desc))[1] as article
    from unnest(${sql.param(feedIds)}::bigint[]) as f(id)
    cross join lateral (
      select id, title, search_vector from entries
      where feed_id = f.id and sanitizer_version > 0
      order by id desc limit ${RECENT_PER_FEED}
    ) x
    where x.title is not null
      -- The first test is cheap and drops most articles before the second.
      and x.search_vector @@ ${query}
      and ts_filter(x.search_vector, '{a,b}') @@ ${query}
    group by f.id
    order by count(*) desc, max(x.id) desc
    limit ${limit}`);
  return rows.map((r) => ({ feedId: Number(r.feedId), article: r.article }));
}

export interface FeedPick {
  url: string;
  title: string;
  folder: { id: string } | { name: string } | null;
}

/**
 * Follows several feeds as one action, so one undo takes it all back, new folders included.
 * Refuses before adding anything when they don't all fit in the reader's allowance.
 */
export async function followMany(
  ctx: CoreContext,
  userId: string,
  picks: FeedPick[],
): Promise<{ added: number; skipped: number }> {
  const group: CoreContext = { ...ctx, eventGroupId: ctx.ids.uuidv7() };
  const fresh: { pick: FeedPick; feedId: number }[] = [];
  let skipped = 0;
  for (const pick of picks) {
    const feed = await findOrCreateFeed(ctx, pick.url);
    const already = await ctx.db.query.subscriptions.findFirst({
      columns: { id: true },
      where: and(eq(subscriptions.userId, userId), eq(subscriptions.feedId, feed.id)),
    });
    if (already || fresh.some((f) => f.feedId === feed.id)) skipped += 1;
    else fresh.push({ pick, feedId: feed.id });
  }
  const limit = await subscriptionLimit(ctx, userId);
  if (limit !== undefined) {
    const [row] = await ctx.db
      .select({ n: count() })
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId));
    const room = Math.max(0, limit - (row?.n ?? 0));
    if (fresh.length > room)
      throw new QuotaExceeded(
        'subscriptions',
        limit,
        `You can follow up to ${String(limit)} feeds, so there is room for ${String(room)} more.`,
      );
  }
  const made = new Map<string, string>();
  let added = 0;
  for (const { pick, feedId } of fresh) {
    let folderId: string | null = null;
    if (pick.folder && 'id' in pick.folder)
      folderId = (await getOwnedFolder(ctx.db, userId, pick.folder.id)).id;
    else if (pick.folder) {
      const { name } = pick.folder;
      folderId = made.get(name) ?? (await findOrCreateFolder(group, userId, { name }));
      made.set(name, folderId);
    }
    try {
      await subscribe(group, userId, { feedId, folderId, customTitle: pick.title });
      added += 1;
    } catch (error) {
      // Followed in another tab a moment ago.
      if (!(error instanceof DomainError && error.code === 'conflict')) throw error;
      skipped += 1;
    }
  }
  return { added, skipped };
}
