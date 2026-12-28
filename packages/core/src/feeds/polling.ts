import type { Random } from '@colophon/contracts';
import { feedHealthTransitions, feeds, fetchLog, outbox } from '@colophon/db';
import { and, asc, eq, isNull, lte, ne, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import {
  DEFAULT_SCHEDULE,
  decideNextFetch,
  type FetchOutcome,
  type ScheduleConfig,
  type ScheduleDecision,
} from './schedule';

/**
 * Feed polling against Postgres (ADR 0008). Feeds are global records, not user state, so
 * these services write no user events.
 */

/** Outbox topic written when a fetch brought new content; Phase 4 parses it. */
export const FEED_FETCHED_TOPIC = 'feed.fetched';

export interface ClaimedFeed {
  feedId: number;
  claimToken: string;
  /** Where to fetch: the confirmed redirect target if any, else the subscribed URL. */
  fetchUrl: string;
  etag: string | null;
  lastModified: string | null;
  bodyHash: string | null;
  subscriberCount: number;
  readersActiveAt: Date | null;
}

/**
 * Claims up to `limit` due feeds, oldest first. `SKIP LOCKED` lets several schedulers run
 * at once without claiming the same feed. Claiming moves `next_fetch_at` to the end of the
 * lease, so the feed is not due again unless its worker never reports back.
 */
export async function claimDueFeeds(
  ctx: CoreContext,
  options: { limit: number; leaseSeconds: number },
): Promise<ClaimedFeed[]> {
  const now = ctx.clock.now();
  const leaseUntil = new Date(now.getTime() + options.leaseSeconds * 1000);
  return ctx.db.transaction(async (tx) => {
    const due = await tx
      .select({ id: feeds.id })
      .from(feeds)
      .where(
        and(
          ne(feeds.healthState, 'dead'),
          isNull(feeds.mergedIntoFeedId),
          lte(feeds.nextFetchAt, now),
        ),
      )
      .orderBy(asc(feeds.nextFetchAt))
      .limit(options.limit)
      .for('update', { skipLocked: true });
    if (due.length === 0) return [];

    const tokens = sql.join(
      due.map((row) => sql`(${row.id}::bigint, ${ctx.ids.uuidv7()}::uuid)`),
      sql`, `,
    );
    const claimed = await tx.execute<{
      id: string | number;
      claim_token: string;
      fetch_url: string;
      etag: string | null;
      last_modified: string | null;
      body_hash: string | null;
      subscriber_count: number;
      readers_active_at: Date | string | null;
    }>(sql`
      update ${feeds}
      set claim_token = c.token,
          claimed_until = ${leaseUntil},
          next_fetch_at = ${leaseUntil},
          updated_at = ${now}
      from (values ${tokens}) as c(id, token)
      where ${feeds.id} = c.id
      returning ${feeds.id} as id, ${feeds.claimToken} as claim_token,
        coalesce(${feeds.canonicalUrl}, ${feeds.url}) as fetch_url,
        ${feeds.etag} as etag, ${feeds.lastModified} as last_modified,
        ${feeds.bodyHash} as body_hash, ${feeds.subscriberCount} as subscriber_count,
        ${feeds.readersActiveAt} as readers_active_at`);
    return claimed.rows.map((row) => ({
      feedId: Number(row.id),
      claimToken: row.claim_token,
      fetchUrl: row.fetch_url,
      etag: row.etag,
      lastModified: row.last_modified,
      bodyHash: row.body_hash,
      subscriberCount: row.subscriber_count,
      readersActiveAt: row.readers_active_at === null ? null : new Date(row.readers_active_at),
    }));
  });
}

/**
 * Keeps a claim alive while its job waits (for example on per-domain politeness), so the
 * scheduler does not hand the feed to another worker. Returns false if the claim was lost.
 */
export async function extendClaim(
  ctx: CoreContext,
  claim: { feedId: number; claimToken: string; untilMs: number },
): Promise<boolean> {
  const until = new Date(claim.untilMs);
  const updated = await ctx.db
    .update(feeds)
    .set({
      claimedUntil: sql`greatest(${feeds.claimedUntil}, ${until})`,
      nextFetchAt: sql`greatest(${feeds.nextFetchAt}, ${until})`,
    })
    .where(and(eq(feeds.id, claim.feedId), eq(feeds.claimToken, claim.claimToken)))
    .returning({ id: feeds.id });
  return updated.length === 1;
}

/** Whether the claim is still the current one (a stale job should do nothing). */
export async function isClaimCurrent(
  ctx: CoreContext,
  claim: { feedId: number; claimToken: string },
): Promise<boolean> {
  const row = await ctx.db.query.feeds.findFirst({
    columns: { id: true },
    where: and(eq(feeds.id, claim.feedId), eq(feeds.claimToken, claim.claimToken)),
  });
  return row !== undefined;
}

export interface FetchReport {
  feedId: number;
  claimToken: string;
  outcome: FetchOutcome;
  /** Present when the fetch returned a new body. */
  content?: {
    bodyHash: string;
    rawObjectKey: string;
    contentType: string | null;
    finalUrl: string;
    bytes: number;
  };
  statusCode: number | null;
  durationMs: number;
  /** Validators from the response (kept from before if the server sent none). */
  etag: string | null;
  lastModified: string | null;
}

export type RecordResult =
  | { status: 'recorded'; decision: ScheduleDecision }
  /** The claim was taken over (lease expired); the report was ignored. */
  | { status: 'stale' };

/**
 * Applies a fetch result in one transaction: scheduling and health, a fetch_log row, a
 * health transition when the state changed, and an outbox row when new content arrived.
 * Only the holder of the current claim may record, so a late worker cannot overwrite the
 * result of a newer fetch.
 */
export async function recordFetchResult(
  ctx: CoreContext,
  report: FetchReport,
  random: Random,
  config: ScheduleConfig = DEFAULT_SCHEDULE,
): Promise<RecordResult> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const [feed] = await tx
      .select()
      .from(feeds)
      .where(and(eq(feeds.id, report.feedId), eq(feeds.claimToken, report.claimToken)))
      .for('update');
    if (!feed) return { status: 'stale' } as const;

    const decision = decideNextFetch(feed, report.outcome, now, random, config);
    const { outcome } = report;
    const succeeded = outcome.kind !== 'error';

    await tx
      .update(feeds)
      .set({
        healthState: decision.healthState,
        consecutiveFailures: decision.consecutiveFailures,
        intervalSeconds: decision.intervalSeconds,
        ewmaGapSeconds: decision.ewmaGapSeconds,
        nextFetchAt: decision.nextFetchAt,
        redirectTarget: decision.redirectTarget,
        redirectHits: decision.redirectHits,
        canonicalUrl: decision.canonicalUrl,
        lastFetchedAt: now,
        ...(succeeded
          ? {
              lastSuccessAt: now,
              lastErrorClass: null,
              etag: report.etag ?? feed.etag,
              lastModified: report.lastModified ?? feed.lastModified,
            }
          : { lastErrorClass: outcome.errorClass }),
        ...(report.content ? { bodyHash: report.content.bodyHash } : {}),
        claimToken: null,
        claimedUntil: null,
        updatedAt: now,
      })
      .where(eq(feeds.id, feed.id));

    await tx.insert(fetchLog).values({
      feedId: feed.id,
      fetchedAt: now,
      result:
        outcome.kind === 'error' ? 'error' : outcome.kind === 'changed' ? 'ok' : 'not_modified',
      statusCode: report.statusCode,
      errorClass: outcome.kind === 'error' ? outcome.errorClass : null,
      durationMs: report.durationMs,
      bytes: report.content?.bytes ?? null,
      etag: report.etag,
      lastModified: report.lastModified,
      rawObjectKey: report.content?.rawObjectKey ?? null,
    });

    if (decision.transition) {
      await tx.insert(feedHealthTransitions).values({
        feedId: feed.id,
        fromState: decision.transition.from,
        toState: decision.transition.to,
        reason: decision.transition.reason,
        occurredAt: now,
      });
    }

    if (report.content && outcome.kind === 'changed') {
      await tx.insert(outbox).values({
        topic: FEED_FETCHED_TOPIC,
        payload: { feedId: feed.id, fetchedAt: now.toISOString(), ...report.content },
        createdAt: now,
        availableAt: now,
      });
    }
    return { status: 'recorded', decision } as const;
  });
}

/**
 * Refreshes every feed's subscriber count and the last time any subscriber used the app
 * (from session activity). Run periodically by the maintenance queue; one statement, so it
 * stays cheap at 25k feeds.
 */
export async function refreshFeedAudience(ctx: CoreContext): Promise<number> {
  const result = await ctx.db.execute(sql`
    with audience as (
      select s.feed_id,
             count(*)::int as subscribers,
             max(a.last_seen) as active_at
      from subscriptions s
      left join (
        select user_id, max(last_seen_at) as last_seen from sessions group by user_id
      ) a on a.user_id = s.user_id
      group by s.feed_id
    )
    update ${feeds} f
    set subscriber_count = coalesce(audience.subscribers, 0),
        readers_active_at = audience.active_at
    from ${feeds} f2
    left join audience on audience.feed_id = f2.id
    where f.id = f2.id
      and (f.subscriber_count is distinct from coalesce(audience.subscribers, 0)
        or f.readers_active_at is distinct from audience.active_at)`);
  return result.rowCount ?? 0;
}

/** Fetch attempts of the last hour, and how many failed. */
export async function fetchesInLastHour(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
): Promise<{ total: number; failed: number }> {
  const since = new Date(ctx.clock.nowMs() - 3_600_000).toISOString();
  const { rows } = await ctx.db.execute<{ total: string; failed: string }>(sql`
    select count(*) as total, count(*) filter (where result = 'error') as failed
    from fetch_log where fetched_at >= ${since}::timestamptz`);
  return { total: Number(rows[0]?.total ?? 0), failed: Number(rows[0]?.failed ?? 0) };
}

/**
 * How far behind schedule polling is: now minus the oldest due `next_fetch_at`, in
 * seconds (0 when nothing is overdue). Exported as the scheduler-lag metric.
 */
export async function schedulerLagSeconds(ctx: CoreContext): Promise<number> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .select({ oldest: sql<Date | string | null>`min(${feeds.nextFetchAt})` })
    .from(feeds)
    .where(
      and(
        ne(feeds.healthState, 'dead'),
        isNull(feeds.mergedIntoFeedId),
        lte(feeds.nextFetchAt, now),
      ),
    );
  if (!row?.oldest) return 0;
  return Math.max(0, (now.getTime() - new Date(row.oldest).getTime()) / 1000);
}
