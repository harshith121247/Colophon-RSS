import { sql } from 'drizzle-orm';
import {
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { bigintIdentityPk, bigintRef, timestamps, tstz } from './columns';

export const FEED_HEALTH_STATES = ['active', 'degraded', 'dead'] as const;
export type FeedHealthState = (typeof FEED_HEALTH_STATES)[number];

export const FULL_TEXT_MODES = ['auto', 'always', 'never'] as const;
export type FullTextMode = (typeof FULL_TEXT_MODES)[number];

/** A feed is global: fetched once no matter how many users subscribe (CLAUDE.md §5). */
export const feeds = pgTable(
  'feeds',
  {
    id: bigintIdentityPk(),
    /** The URL we fetch. Unique: one row per feed for the whole platform. */
    url: text('url').notNull().unique(),
    /**
     * Where the feed really lives, once permanent redirects (301/308) have pointed there
     * consistently. Fetches use `canonical_url ?? url`; `url` stays as the identity.
     */
    canonicalUrl: text('canonical_url'),
    /** The permanent-redirect target seen on recent fetches, and how many times in a row. */
    redirectTarget: text('redirect_target'),
    redirectHits: integer('redirect_hits').notNull().default(0),
    siteUrl: text('site_url'),
    title: text('title'),
    description: text('description'),
    lang: text('lang'),
    /** A picture the feed names for itself; often a wide logo rather than an icon. */
    iconUrl: text('icon_url'),
    /** The website's own small icon, found on its home page; null when it has none we can show. */
    siteIconUrl: text('site_icon_url'),
    /** When we last looked for it; null means never. */
    siteIconCheckedAt: tstz('site_icon_checked_at'),

    // HTTP caching validators (conditional GET).
    etag: text('etag'),
    lastModified: text('last_modified'),
    /** Fallback change detection for servers that ignore validators. */
    bodyHash: text('body_hash'),

    // Scheduling and health (Phase 3).
    healthState: text('health_state').$type<FeedHealthState>().notNull().default('active'),
    /**
     * Set when this feed turned out to be the same as another (a permanent redirect to an
     * address we already fetch). Subscriptions move to that feed; this one stops (ADR 0011).
     */
    mergedIntoFeedId: bigintRef('merged_into_feed_id').references((): AnyPgColumn => feeds.id, {
      onDelete: 'set null',
    }),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastErrorClass: text('last_error_class'),
    lastFetchedAt: tstz('last_fetched_at'),
    lastSuccessAt: tstz('last_success_at'),
    nextFetchAt: tstz('next_fetch_at').notNull().defaultNow(),
    intervalSeconds: integer('interval_seconds').notNull().default(3600),
    /** The feed's own "check me every N seconds" hint (`<ttl>`, `sy:updatePeriod`). */
    updatePeriodSeconds: integer('update_period_seconds'),
    /**
     * When to fetch whole articles: `auto` only for feeds that send teasers, `always`, or
     * `never`. Per feed, not per user, because a feed is fetched once for everyone.
     */
    fullTextMode: text('full_text_mode').$type<FullTextMode>().notNull().default('auto'),
    /** Exponentially weighted moving average of the gap between posts. */
    ewmaGapSeconds: doublePrecision('ewma_gap_seconds'),
    /**
     * Claim lease. Claiming pushes `next_fetch_at` to `claimed_until`, so a claimed feed is
     * simply not due and becomes due again by itself if its worker dies. A worker may only
     * record results while `claim_token` still matches, so a late worker cannot overwrite
     * a newer claim.
     */
    claimToken: uuid('claim_token'),
    claimedUntil: tstz('claimed_until'),

    // Refreshed by a maintenance job: shown in our User-Agent and used to prioritize feeds
    // whose readers are active.
    subscriberCount: integer('subscriber_count').notNull().default(0),
    readersActiveAt: tstz('readers_active_at'),

    // WebSub push (reserved; not scheduled for v1).
    websubHub: text('websub_hub'),
    websubLeaseUntil: tstz('websub_lease_until'),

    ...timestamps,
  },
  (t) => [
    // Finding the feed a merged duplicate points to, and its merged duplicates.
    index('feeds_merged_into_idx').on(t.mergedIntoFeedId),
    check('feeds_health_state_check', sql`${t.healthState} in ('active', 'degraded', 'dead')`),
    check('feeds_full_text_mode_check', sql`${t.fullTextMode} in ('auto', 'always', 'never')`),
    check('feeds_interval_check', sql`${t.intervalSeconds} > 0`),
    check('feeds_redirect_hits_check', sql`${t.redirectHits} >= 0`),
    check('feeds_subscriber_count_check', sql`${t.subscriberCount} >= 0`),
    // The scheduler's claim query: due feeds that are not dead, oldest first.
    index('feeds_due_idx')
      .on(t.nextFetchAt)
      .where(sql`${t.healthState} <> 'dead'`),
  ],
);

/** Audit trail of health changes, surfaced to subscribers (Phase 3). */
export const feedHealthTransitions = pgTable(
  'feed_health_transitions',
  {
    id: bigintIdentityPk(),
    feedId: bigintRef('feed_id')
      .notNull()
      .references(() => feeds.id, { onDelete: 'cascade' }),
    fromState: text('from_state').$type<FeedHealthState>().notNull(),
    toState: text('to_state').$type<FeedHealthState>().notNull(),
    reason: text('reason'),
    occurredAt: tstz('occurred_at').notNull(),
  },
  (t) => [index('feed_health_transitions_feed_idx').on(t.feedId, t.occurredAt.desc())],
);
