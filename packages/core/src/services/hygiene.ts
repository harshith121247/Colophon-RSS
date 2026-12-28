/**
 * Subscription hygiene (ADR 0017): how much of each followed feed a reader really opens, counted
 * once a night from the event log, and which feeds they may want to stop following.
 */
import { subscriptions } from '@colophon/db';
import { and, eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { recordEvents } from '../events';
import { getOwnedSubscription, moveSubscription } from './subscriptions';

const DAY_MS = 86_400_000;
/** The stretch of time the numbers describe. */
export const STATS_DAYS = 90;
/** A feed is only judged after this long, and when it sent at least this much. */
export const TIDY_MIN_DAYS = 30;
export const TIDY_MIN_RECEIVED = 10;
/** Opening fewer than one article in this many counts as hardly ever. */
export const TIDY_ONE_IN = 50;
/** Someone who opened less than this altogether was away; that says nothing about one feed. */
export const TIDY_MIN_OPENED_OVERALL = 5;
/** "Keep it" hides the suggestion for this long. */
export const TIDY_SNOOZE_DAYS = 90;

/**
 * Counts, for every subscription, what arrived, what was opened and what is starred. Feeds are
 * counted once and shared by their followers; only recent followers need a count of their own.
 */
export async function rollUpReading(ctx: Pick<CoreContext, 'db' | 'clock'>): Promise<number> {
  const now = ctx.clock.now().toISOString();
  const since = new Date(ctx.clock.nowMs() - STATS_DAYS * DAY_MS).toISOString();
  const result = await ctx.db.execute(sql`
    with arrived as (
      select feed_id, count(*)::int as n from entries
      where ingested_at >= ${since}::timestamptz and sanitizer_version > 0
      group by feed_id
    ), opened as (
      select (payload->>'subscriptionId')::uuid as id, count(distinct payload->>'entryId')::int as n,
             max(occurred_at) as last_at
      from user_events
      where occurred_at >= ${since}::timestamptz and type = 'entry.opened'
        and payload->>'subscriptionId' is not null
      group by 1
    ), stars as (
      select u.user_id, e.feed_id, count(*)::int as n
      from entry_user_state u join entries e on e.id = u.entry_id
      where u.starred_at is not null
      group by u.user_id, e.feed_id
    )
    insert into subscription_stats (subscription_id, received, opened, starred, last_opened_at, computed_at)
    select s.id,
      case when s.created_at <= ${since}::timestamptz then coalesce(a.n, 0)
        else (select count(*)::int from entries e
          where e.feed_id = s.feed_id and e.ingested_at >= s.created_at and e.sanitizer_version > 0)
      end,
      coalesce(o.n, 0), coalesce(st.n, 0), o.last_at, ${now}::timestamptz
    from subscriptions s
    left join arrived a on a.feed_id = s.feed_id
    left join opened o on o.id = s.id
    left join stars st on st.user_id = s.user_id and st.feed_id = s.feed_id
    on conflict (subscription_id) do update set
      received = excluded.received, opened = excluded.opened, starred = excluded.starred,
      last_opened_at = coalesce(excluded.last_opened_at, subscription_stats.last_opened_at),
      computed_at = excluded.computed_at`);
  return result.rowCount ?? 0;
}

/** Why a feed is suggested for tidying, or null when it isn't. */
export type TidyReason = 'stopped' | 'never' | 'rarely';

export interface FeedReading {
  subscriptionId: string;
  received: number;
  opened: number;
  starred: number;
  lastOpenedAt: Date | null;
  reason: TidyReason | null;
}

interface Judged {
  received: number;
  opened: number;
  starred: number;
  health: string;
  followedAt: Date;
  snoozedUntil: Date | null;
}

export function tidyReason(feed: Judged, openedOverall: number, now: Date): TidyReason | null {
  if (feed.snoozedUntil !== null && feed.snoozedUntil > now) return null;
  if (feed.health === 'dead') return 'stopped';
  if (
    now.getTime() - feed.followedAt.getTime() < TIDY_MIN_DAYS * DAY_MS ||
    feed.received < TIDY_MIN_RECEIVED ||
    feed.starred > 0 ||
    openedOverall < TIDY_MIN_OPENED_OVERALL
  )
    return null;
  if (feed.opened === 0) return 'never';
  return feed.opened * TIDY_ONE_IN < feed.received ? 'rarely' : null;
}

/** Every followed feed with its numbers, as of the last nightly count. */
export async function readingByFeed(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  userId: string,
): Promise<{ countedAt: Date | null; feeds: FeedReading[] }> {
  const { rows } = await ctx.db.execute<{
    id: string;
    received: number | null;
    opened: number | null;
    starred: number | null;
    lastOpenedAt: string | Date | null;
    computedAt: string | Date | null;
    health: string;
    followedAt: string | Date;
    snoozedUntil: string | Date | null;
  }>(sql`
    select s.id, st.received, st.opened, st.starred, st.last_opened_at as "lastOpenedAt",
      st.computed_at as "computedAt", f.health_state as health, s.created_at as "followedAt",
      s.tidy_snoozed_until as "snoozedUntil"
    from subscriptions s
    join feeds f on f.id = s.feed_id
    left join subscription_stats st on st.subscription_id = s.id
    where s.user_id = ${userId}::uuid
    order by s.created_at, s.id`);
  const date = (v: string | Date | null) => (v === null ? null : new Date(v));
  const openedOverall = rows.reduce((sum, r) => sum + (r.opened ?? 0), 0);
  const now = ctx.clock.now();
  const counted = rows.flatMap((r) => (r.computedAt === null ? [] : [new Date(r.computedAt)]));
  return {
    countedAt: counted.length === 0 ? null : new Date(Math.max(...counted.map((d) => d.getTime()))),
    feeds: rows.map((r) => {
      const numbers = {
        received: r.received ?? 0,
        opened: r.opened ?? 0,
        starred: r.starred ?? 0,
      };
      return {
        subscriptionId: r.id,
        ...numbers,
        lastOpenedAt: date(r.lastOpenedAt),
        reason: tidyReason(
          {
            ...numbers,
            health: r.health,
            followedAt: new Date(r.followedAt),
            snoozedUntil: date(r.snoozedUntil),
          },
          openedOverall,
          now,
        ),
      };
    }),
  };
}

/**
 * "Keep it": not suggested again for a while. With a folder (null for none) it also moves
 * there, as one action with one undo.
 */
export async function keepFeed(
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
  folderId?: string | null,
): Promise<void> {
  const group: CoreContext = { ...ctx, eventGroupId: ctx.eventGroupId ?? ctx.ids.uuidv7() };
  if (folderId !== undefined) await moveSubscription(group, userId, subscriptionId, folderId);
  await ctx.db.transaction(async (tx) => {
    const sub = await getOwnedSubscription(tx, userId, subscriptionId);
    const until = new Date(ctx.clock.nowMs() + TIDY_SNOOZE_DAYS * DAY_MS);
    await tx
      .update(subscriptions)
      .set({ tidySnoozedUntil: until, updatedAt: ctx.clock.now() })
      .where(and(eq(subscriptions.id, sub.id), eq(subscriptions.userId, userId)));
    await recordEvents(tx, group, userId, [
      {
        type: 'subscription.kept',
        payload: {
          subscriptionId: sub.id,
          from: sub.tidySnoozedUntil?.toISOString() ?? null,
          to: until.toISOString(),
        },
      },
    ]);
  });
}
