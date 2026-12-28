import type { Random } from '@colophon/contracts';

/**
 * Pure scheduling math for feed polling (ADR 0008). No I/O: inputs in, decisions out, so
 * every rule is unit- and property-tested with fake time.
 */

export type HealthState = 'active' | 'degraded' | 'dead';

export interface ScheduleConfig {
  minIntervalSeconds: number;
  maxIntervalSeconds: number;
  /** ± fraction of the delay, so feeds added together do not stay in lockstep. */
  jitterRatio: number;
  /** Weight of the newest observation in the gap estimate. */
  ewmaAlpha: number;
  /** First retry delay after a failure; doubles per consecutive failure. */
  backoffBaseSeconds: number;
  maxBackoffSeconds: number;
  /** Consecutive failures before a feed is shown as degraded. */
  degradedAfterFailures: number;
  /** A feed dies only after this many consecutive failures... */
  deadAfterFailures: number;
  /** ...and no success for this long. */
  deadAfterSeconds: number;
  /** Permanent-redirect sightings in a row before we move to the new address. */
  redirectConfirmations: number;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  minIntervalSeconds: 15 * 60,
  maxIntervalSeconds: 24 * 60 * 60,
  jitterRatio: 0.1,
  ewmaAlpha: 0.3,
  backoffBaseSeconds: 15 * 60,
  maxBackoffSeconds: 24 * 60 * 60,
  degradedAfterFailures: 3,
  deadAfterFailures: 10,
  deadAfterSeconds: 14 * 24 * 60 * 60,
  redirectConfirmations: 3,
};

const DAY = 24 * 60 * 60;

/** Feed state the scheduler reads and writes. */
export interface FeedScheduleState {
  healthState: HealthState;
  consecutiveFailures: number;
  intervalSeconds: number;
  ewmaGapSeconds: number | null;
  lastFetchedAt: Date | null;
  lastSuccessAt: Date | null;
  createdAt: Date;
  redirectTarget: string | null;
  redirectHits: number;
  canonicalUrl: string | null;
  subscriberCount: number;
  readersActiveAt: Date | null;
  /** The feed's own update hint (`<ttl>`, `sy:updatePeriod`), from the parser. */
  updatePeriodSeconds: number | null;
}

export type FetchOutcome =
  | {
      kind: 'changed' | 'unchanged';
      cacheMaxAgeMs: number | null;
      retryAfterMs: number | null;
      redirects: { to: string; status: number }[];
    }
  | {
      kind: 'error';
      errorClass: string;
      status: number | null;
      retryAfterMs: number | null;
      redirects: { to: string; status: number }[];
    };

export interface ScheduleDecision {
  healthState: HealthState;
  consecutiveFailures: number;
  intervalSeconds: number;
  ewmaGapSeconds: number | null;
  nextFetchAt: Date;
  redirectTarget: string | null;
  redirectHits: number;
  canonicalUrl: string | null;
  /** Set when the health state changed, for the transition log. */
  transition: { from: HealthState; to: HealthState; reason: string } | null;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Updates the estimated gap between changes from one observation. We only see whether the
 * feed changed during the window since the last fetch: if it did, the change happened
 * within it (on average halfway), so the estimate moves toward half the window; if it did
 * not, the real gap is longer than the window, so the estimate moves toward twice it.
 * Polling then settles where about half of all fetches find something new. Phase 4 can
 * refine this with real posting times.
 */
export function updateGapEstimate(
  previous: number | null,
  elapsedSeconds: number,
  changed: boolean,
  alpha: number,
): number {
  const sample = changed ? elapsedSeconds / 2 : elapsedSeconds * 2;
  if (previous === null) return sample;
  return alpha * sample + (1 - alpha) * previous;
}

/**
 * Stretches the interval for feeds nobody is reading: 1× with recent readers, 2× after a
 * quiet week, 4× after a quiet month; feeds without subscribers wait the maximum.
 */
export function readerActivityFactor(state: FeedScheduleState, now: Date): number {
  if (state.subscriberCount === 0) return Number.POSITIVE_INFINITY;
  if (!state.readersActiveAt) return 2;
  const idleSeconds = (now.getTime() - state.readersActiveAt.getTime()) / 1000;
  if (idleSeconds > 30 * DAY) return 4;
  if (idleSeconds > 7 * DAY) return 2;
  return 1;
}

/** Exponential backoff for the n-th consecutive failure (n ≥ 1), capped. */
export function backoffSeconds(failures: number, config: ScheduleConfig): number {
  const exponent = Math.min(Math.max(failures - 1, 0), 30);
  return Math.min(config.backoffBaseSeconds * 2 ** exponent, config.maxBackoffSeconds);
}

function jitter(seconds: number, ratio: number, random: Random): number {
  return seconds * (1 + ratio * (2 * random.next() - 1));
}

/** Follows the redirect chain only while every hop is permanent (301/308). */
function permanentTarget(redirects: { to: string; status: number }[]): string | null {
  let target: string | null = null;
  for (const hop of redirects) {
    if (hop.status !== 301 && hop.status !== 308) break;
    target = hop.to;
  }
  return target;
}

/**
 * Decides what happens after a fetch: health, the next interval, when to fetch next, and
 * whether a permanent redirect has been seen often enough to move the feed.
 */
export function decideNextFetch(
  state: FeedScheduleState,
  outcome: FetchOutcome,
  now: Date,
  random: Random,
  config: ScheduleConfig = DEFAULT_SCHEDULE,
): ScheduleDecision {
  const nowMs = now.getTime();
  const at = (seconds: number) => new Date(nowMs + Math.round(seconds * 1000));
  const retryAfterSeconds = (outcome.retryAfterMs ?? 0) / 1000;

  // Permanent redirects: move only after consistent sightings; temporary ones never move us.
  const target = permanentTarget(outcome.redirects);
  let redirectTarget: string | null = null;
  let redirectHits = 0;
  let canonicalUrl = state.canonicalUrl;
  if (target && outcome.kind !== 'error') {
    redirectHits = target === state.redirectTarget ? state.redirectHits + 1 : 1;
    redirectTarget = target;
    if (redirectHits >= config.redirectConfirmations) {
      canonicalUrl = target;
      redirectTarget = null;
      redirectHits = 0;
    }
  } else if (target) {
    // A failed fetch neither confirms nor resets the pending redirect.
    redirectTarget = state.redirectTarget;
    redirectHits = state.redirectHits;
  }

  if (outcome.kind === 'error') {
    const failures = state.consecutiveFailures + 1;
    const lastGoodMs = (state.lastSuccessAt ?? state.createdAt).getTime();
    const failingForSeconds = (nowMs - lastGoodMs) / 1000;
    let healthState: HealthState = state.healthState;
    let reason = `${outcome.errorClass}${outcome.status ? ` (${String(outcome.status)})` : ''}`;
    if (outcome.status === 410) {
      // 410 Gone is the server saying the feed is permanently removed.
      healthState = 'dead';
      reason = 'Gone (410)';
    } else if (
      failures >= config.deadAfterFailures &&
      failingForSeconds >= config.deadAfterSeconds
    ) {
      healthState = 'dead';
    } else if (failures >= config.degradedAfterFailures) {
      healthState = 'degraded';
    }
    const delay = Math.max(
      jitter(backoffSeconds(failures, config), config.jitterRatio, random),
      retryAfterSeconds,
    );
    return {
      healthState,
      consecutiveFailures: failures,
      intervalSeconds: state.intervalSeconds,
      ewmaGapSeconds: state.ewmaGapSeconds,
      nextFetchAt: at(delay),
      redirectTarget,
      redirectHits,
      canonicalUrl,
      transition:
        healthState === state.healthState
          ? null
          : { from: state.healthState, to: healthState, reason },
    };
  }

  const elapsedSeconds = state.lastFetchedAt
    ? Math.max((nowMs - state.lastFetchedAt.getTime()) / 1000, 1)
    : state.intervalSeconds;
  const ewmaGapSeconds = updateGapEstimate(
    state.ewmaGapSeconds,
    elapsedSeconds,
    outcome.kind === 'changed',
    config.ewmaAlpha,
  );
  const factor = readerActivityFactor(state, now);
  const intervalSeconds = Math.round(
    clamp(ewmaGapSeconds * factor, config.minIntervalSeconds, config.maxIntervalSeconds),
  );
  // Server and feed hints are lower bounds. Caching and update-period hints are capped at our
  // maximum interval, but an explicit Retry-After is honored in full (the fetcher caps it at
  // a week).
  const cacheSeconds = Math.min(
    Math.max((outcome.cacheMaxAgeMs ?? 0) / 1000, state.updatePeriodSeconds ?? 0),
    config.maxIntervalSeconds,
  );
  const delay = Math.max(
    jitter(intervalSeconds, config.jitterRatio, random),
    cacheSeconds,
    retryAfterSeconds,
  );
  return {
    healthState: 'active',
    consecutiveFailures: 0,
    intervalSeconds,
    ewmaGapSeconds,
    nextFetchAt: at(delay),
    redirectTarget,
    redirectHits,
    canonicalUrl,
    transition:
      state.healthState === 'active'
        ? null
        : { from: state.healthState, to: 'active', reason: 'Fetched successfully' },
  };
}
