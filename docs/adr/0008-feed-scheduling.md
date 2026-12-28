# 0008 — Feed scheduling, leases, intervals, health, and politeness

- **Status:** accepted
- **Date:** 2026-12-21
- **Phase:** 3

## Context

Up to 25,000 global feeds must be polled on time, never twice at once, never forgotten
after a crash, and never so often that we burden a site. Busy feeds should be checked
often, quiet ones rarely, broken ones less and less.

## Decision

**Claiming (Postgres is the source of truth)**

- The scheduler runs `SELECT … FOR UPDATE SKIP LOCKED` over due, non-dead feeds, oldest
  first, in capped batches per tick. Several schedulers can run safely.
- Claiming sets a fresh `claim_token` and pushes `next_fetch_at` to the end of a 30-minute
  lease (`claimed_until`). A claimed feed is therefore simply not due; if its worker dies,
  it becomes due again by itself. No separate "in flight" index is needed.
- Jobs get the ID `fetch-{feedId}-{claimToken}` (dashes: BullMQ reserves `:`), so a
  retried enqueue never duplicates and each claim is a distinct job.
- Results are recorded only while the claim token still matches; a late or duplicated
  worker cannot overwrite a newer result. A job whose claim is gone does nothing.
- If enqueueing fails after claiming, the feeds return when the lease ends.

**Intervals**

- The gap between changes is estimated from what each fetch sees: if the feed changed,
  the change happened within the window (on average halfway), so the estimate moves toward
  half the window; if not, toward twice it. Polling settles where about half of all
  fetches find something new. Phase 4 can refine this with real posting dates.
- Clamped to 15 min–24 h, then ±10% jitter. Feeds without readers for a week wait 2×, for
  a month 4×; feeds without subscribers wait the maximum. Feeds whose readers were active
  in the last day get BullMQ priority.
- Server hints are lower bounds: `Cache-Control`/`Expires` (capped at 24 h) and
  `Retry-After` (honored in full, capped at a week by the fetcher). Feed-level hints
  (`<ttl>`, `sy:updatePeriod`) arrive with the parser in Phase 4.
- Reader activity comes from `sessions.last_seen_at`, now updated at most hourly; a
  maintenance job refreshes `subscriber_count` and `readers_active_at` every 15 minutes.

**Health**

- Failure: backoff 15 min doubling to a 24 h cap (+ jitter), never sooner than
  `Retry-After`. Three consecutive failures → `degraded`; ten failures _and_ two weeks
  without success → `dead`. `410 Gone` → `dead` at once. Any success → `active`.
- Every transition is written to `feed_health_transitions` with a reason, for
  subscribers to see. Dead feeds are never claimed; reviving them is a Phase 6 action.

**Redirects**

- Permanent redirects (301/308, the whole chain) are counted; after 3 consecutive
  sightings of the same target, `canonical_url` is set and fetches use it. `url` stays the
  feed's identity (merging duplicate feeds is later work). Temporary redirects never move a
  feed.

**Politeness**

- Token bucket per registrable domain (Public Suffix List via `tldts`): burst 3, then one
  fetch every 5 s. Known shared hosts (Substack, Medium, Blogspot, WordPress.com,
  FeedBurner, GitHub Pages, …) share one bucket per host: burst 10, 2 per second. At most 2
  open fetches per site, via expiring slots so a crashed worker never blocks a site.
- No token or no slot → the job is moved to BullMQ's delayed set for the exact wait (plus
  jitter) and its claim is extended; nothing busy-waits.

**Jobs**

- Fetch jobs: 3 attempts with exponential backoff for infrastructure failures (database,
  storage); failed jobs are kept 7 days as the dead-letter queue and counted in metrics.
  Fetch failures themselves are results, not job failures.
- New content: raw body gzipped to object storage under `raw/{day}/{feedId}/…`, a
  `fetch_log` row, and an outbox row (`feed.fetched`) for the Phase 4 parser — all in one
  transaction with the schedule update. Raw payloads are kept 30 days (owner decision);
  pruning deletes whole day folders nightly.

## Consequences

- Verified by a synthetic farm: 25,000 simulated feeds for 24 simulated hours through the
  real claim, fetch job, Redis politeness, and Postgres, with an independent replay of every
  site's allowance (`pnpm farm`, CI job on main and phase branches).
- The interval estimator is deliberately simple; posting dates from Phase 4 will make it
  sharper without changing the schedule's shape.
