import { seededRandom } from '@colophon/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCHEDULE as C,
  backoffSeconds,
  decideNextFetch,
  readerActivityFactor,
  updateGapEstimate,
  type FeedScheduleState,
  type FetchOutcome,
} from './schedule';

const NOW = new Date(Date.UTC(2026, 0, 10, 12, 0, 0));
const HOUR = 3600;
const DAY = 24 * HOUR;
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
const noRandom = { next: () => 0.5 }; // jitter factor exactly 1

function feed(overrides: Partial<FeedScheduleState> = {}): FeedScheduleState {
  return {
    healthState: 'active',
    consecutiveFailures: 0,
    intervalSeconds: HOUR,
    ewmaGapSeconds: HOUR,
    lastFetchedAt: ago(HOUR),
    lastSuccessAt: ago(HOUR),
    createdAt: ago(30 * DAY),
    redirectTarget: null,
    redirectHits: 0,
    canonicalUrl: null,
    subscriberCount: 5,
    readersActiveAt: ago(HOUR),
    updatePeriodSeconds: null,
    ...overrides,
  };
}

const ok = (kind: 'changed' | 'unchanged', extra: Partial<FetchOutcome> = {}): FetchOutcome =>
  ({
    kind,
    cacheMaxAgeMs: null,
    retryAfterMs: null,
    redirects: [],
    ...extra,
  }) as FetchOutcome;

const fail = (
  errorClass: string,
  status: number | null = null,
  retryAfterMs: number | null = null,
): FetchOutcome => ({
  kind: 'error',
  errorClass,
  status,
  retryAfterMs,
  redirects: [],
});

const secondsUntil = (date: Date) => (date.getTime() - NOW.getTime()) / 1000;

describe('gap estimate', () => {
  it('shrinks when a change is found and grows when none is', () => {
    expect(updateGapEstimate(HOUR, HOUR, true, 0.3)).toBeLessThan(HOUR);
    expect(updateGapEstimate(HOUR, HOUR, false, 0.3)).toBeGreaterThan(HOUR);
    expect(updateGapEstimate(null, HOUR, true, 0.3)).toBe(HOUR / 2);
  });

  it('converges toward a feed that changes about every 4 hours', () => {
    // Simulate a feed that posts every 4 h, polled at whatever interval we choose.
    let estimate: number | null = null;
    let t = 0;
    let lastPost = 0;
    for (let i = 0; i < 400; i++) {
      const wait = Math.min(Math.max(estimate ?? HOUR, 15 * 60), DAY);
      t += wait;
      const changed = Math.floor(t / (4 * HOUR)) > Math.floor(lastPost / (4 * HOUR));
      if (changed) lastPost = t;
      estimate = updateGapEstimate(estimate, wait, changed, 0.3);
    }
    expect(estimate).toBeGreaterThan(2 * HOUR);
    expect(estimate).toBeLessThan(8 * HOUR);
  });
});

describe('successful fetches', () => {
  it('keeps the interval within 15 minutes and 24 hours, plus jitter', () => {
    const fast = decideNextFetch(feed({ ewmaGapSeconds: 60 }), ok('changed'), NOW, noRandom);
    expect(fast.intervalSeconds).toBe(C.minIntervalSeconds);
    const slow = decideNextFetch(
      feed({ ewmaGapSeconds: 30 * DAY }),
      ok('unchanged'),
      NOW,
      noRandom,
    );
    expect(slow.intervalSeconds).toBe(C.maxIntervalSeconds);
  });

  it('treats server hints as lower bounds', () => {
    const cached = decideNextFetch(
      feed(),
      ok('unchanged', { cacheMaxAgeMs: 6 * HOUR * 1000 }),
      NOW,
      noRandom,
    );
    expect(secondsUntil(cached.nextFetchAt)).toBe(6 * HOUR);
    // Caching hints never push past our maximum interval...
    const longCache = decideNextFetch(
      feed(),
      ok('unchanged', { cacheMaxAgeMs: 30 * DAY * 1000 }),
      NOW,
      noRandom,
    );
    expect(secondsUntil(longCache.nextFetchAt)).toBe(DAY);
    // ...but an explicit Retry-After is honored in full.
    const retry = decideNextFetch(
      feed(),
      ok('unchanged', { retryAfterMs: 2 * DAY * 1000 }),
      NOW,
      noRandom,
    );
    expect(secondsUntil(retry.nextFetchAt)).toBe(2 * DAY);
  });

  it("respects the feed's own update period, capped at 24 hours", () => {
    const hinted = decideNextFetch(
      feed({ updatePeriodSeconds: 6 * HOUR }),
      ok('changed'),
      NOW,
      noRandom,
    );
    expect(secondsUntil(hinted.nextFetchAt)).toBe(6 * HOUR);
    const yearly = decideNextFetch(
      feed({ updatePeriodSeconds: 365 * DAY }),
      ok('changed'),
      NOW,
      noRandom,
    );
    expect(secondsUntil(yearly.nextFetchAt)).toBe(DAY);
  });

  it('applies ±10% jitter', () => {
    const low = decideNextFetch(feed(), ok('unchanged'), NOW, { next: () => 0 });
    const high = decideNextFetch(feed(), ok('unchanged'), NOW, { next: () => 0.999999 });
    expect(secondsUntil(low.nextFetchAt)).toBeCloseTo(low.intervalSeconds * 0.9, 0);
    expect(secondsUntil(high.nextFetchAt)).toBeCloseTo(high.intervalSeconds * 1.1, 0);
  });

  it('slows down feeds nobody is reading', () => {
    expect(readerActivityFactor(feed(), NOW)).toBe(1);
    expect(readerActivityFactor(feed({ readersActiveAt: ago(10 * DAY) }), NOW)).toBe(2);
    expect(readerActivityFactor(feed({ readersActiveAt: ago(60 * DAY) }), NOW)).toBe(4);
    const orphan = decideNextFetch(feed({ subscriberCount: 0 }), ok('changed'), NOW, noRandom);
    expect(orphan.intervalSeconds).toBe(C.maxIntervalSeconds);
  });

  it('recovers a degraded feed and records the transition', () => {
    const decision = decideNextFetch(
      feed({ healthState: 'degraded', consecutiveFailures: 4 }),
      ok('unchanged'),
      NOW,
      noRandom,
    );
    expect(decision).toMatchObject({ healthState: 'active', consecutiveFailures: 0 });
    expect(decision.transition).toEqual({
      from: 'degraded',
      to: 'active',
      reason: 'Fetched successfully',
    });
  });
});

describe('failures', () => {
  it('backs off exponentially and caps at 24 hours', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map((n) => backoffSeconds(n, C))).toEqual([
      900, 1800, 3600, 7200, 14400, 28800, 57600, 86400,
    ]);
  });

  it('honors Retry-After when it is longer than the backoff', () => {
    const decision = decideNextFetch(
      feed(),
      fail('rate_limited', 429, 3 * HOUR * 1000),
      NOW,
      noRandom,
    );
    expect(secondsUntil(decision.nextFetchAt)).toBe(3 * HOUR);
  });

  it('goes active → degraded after 3 failures, with a reason', () => {
    let state = feed();
    const states: string[] = [];
    for (let i = 0; i < 3; i++) {
      const d = decideNextFetch(state, fail('http_5xx', 503), NOW, noRandom);
      states.push(d.healthState);
      if (d.transition)
        expect(d.transition).toEqual({ from: 'active', to: 'degraded', reason: 'http_5xx (503)' });
      state = { ...state, healthState: d.healthState, consecutiveFailures: d.consecutiveFailures };
    }
    expect(states).toEqual(['active', 'active', 'degraded']);
  });

  it('dies only after many failures and two weeks without success', () => {
    const recent = feed({
      healthState: 'degraded',
      consecutiveFailures: 20,
      lastSuccessAt: ago(3 * DAY),
    });
    expect(decideNextFetch(recent, fail('timeout'), NOW, noRandom).healthState).toBe('degraded');
    const longGone = feed({
      healthState: 'degraded',
      consecutiveFailures: 9,
      lastSuccessAt: ago(20 * DAY),
    });
    expect(decideNextFetch(longGone, fail('timeout'), NOW, noRandom)).toMatchObject({
      healthState: 'dead',
      transition: { from: 'degraded', to: 'dead', reason: 'timeout' },
    });
  });

  it('treats 410 Gone as dead immediately', () => {
    expect(decideNextFetch(feed(), fail('http_4xx', 410), NOW, noRandom)).toMatchObject({
      healthState: 'dead',
      transition: { from: 'active', to: 'dead', reason: 'Gone (410)' },
    });
  });
});

describe('permanent redirects', () => {
  const moved = (to: string, status = 301) => ok('unchanged', { redirects: [{ to, status }] });

  it('moves the feed only after 3 consistent sightings', () => {
    let state = feed();
    for (let i = 1; i <= 2; i++) {
      const d = decideNextFetch(state, moved('https://new.example/feed'), NOW, noRandom);
      expect(d).toMatchObject({
        redirectTarget: 'https://new.example/feed',
        redirectHits: i,
        canonicalUrl: null,
      });
      state = { ...state, redirectTarget: d.redirectTarget, redirectHits: d.redirectHits };
    }
    const third = decideNextFetch(state, moved('https://new.example/feed', 308), NOW, noRandom);
    expect(third).toMatchObject({
      canonicalUrl: 'https://new.example/feed',
      redirectTarget: null,
      redirectHits: 0,
    });
  });

  it('restarts the count when the target changes or the redirect stops', () => {
    const pending = feed({ redirectTarget: 'https://a.example/', redirectHits: 2 });
    expect(decideNextFetch(pending, moved('https://b.example/'), NOW, noRandom)).toMatchObject({
      redirectTarget: 'https://b.example/',
      redirectHits: 1,
    });
    expect(decideNextFetch(pending, ok('unchanged'), NOW, noRandom)).toMatchObject({
      redirectTarget: null,
      redirectHits: 0,
    });
  });

  it('never moves on temporary redirects, even mixed into a chain', () => {
    const temporary = decideNextFetch(feed(), moved('https://tmp.example/', 302), NOW, noRandom);
    expect(temporary).toMatchObject({ redirectTarget: null, redirectHits: 0 });
    const chain = ok('unchanged', {
      redirects: [
        { to: 'https://perm.example/', status: 301 },
        { to: 'https://tmp.example/', status: 307 },
      ],
    });
    expect(decideNextFetch(feed(), chain, NOW, noRandom).redirectTarget).toBe(
      'https://perm.example/',
    );
  });
});

describe('invariants (property tests)', () => {
  const stateArb = fc.record({
    healthState: fc.constantFrom('active' as const, 'degraded' as const),
    consecutiveFailures: fc.nat(40),
    intervalSeconds: fc.integer({ min: 60, max: 2 * DAY }),
    ewmaGapSeconds: fc.option(fc.double({ min: 1, max: 90 * DAY, noNaN: true }), { nil: null }),
    lastFetchedAt: fc.option(fc.integer({ min: 1, max: 60 * DAY }).map(ago), { nil: null }),
    lastSuccessAt: fc.option(fc.integer({ min: 1, max: 60 * DAY }).map(ago), { nil: null }),
    createdAt: fc.constant(ago(90 * DAY)),
    redirectTarget: fc.constant(null),
    redirectHits: fc.constant(0),
    canonicalUrl: fc.constant(null),
    subscriberCount: fc.nat(100),
    readersActiveAt: fc.option(fc.integer({ min: 0, max: 90 * DAY }).map(ago), { nil: null }),
    updatePeriodSeconds: fc.option(fc.integer({ min: 0, max: 30 * DAY }), { nil: null }),
  });
  const hintArb = fc.option(fc.integer({ min: 0, max: 7 * DAY * 1000 }), { nil: null });
  const outcomeArb: fc.Arbitrary<FetchOutcome> = fc.oneof(
    fc.record({
      kind: fc.constantFrom('changed' as const, 'unchanged' as const),
      cacheMaxAgeMs: hintArb,
      retryAfterMs: hintArb,
      redirects: fc.constant<{ to: string; status: number }[]>([]),
    }),
    fc.record({
      kind: fc.constant('error' as const),
      errorClass: fc.constantFrom('timeout', 'dns', 'http_5xx', 'rate_limited'),
      status: fc.constantFrom(null, 500, 503, 429),
      retryAfterMs: hintArb,
      redirects: fc.constant<{ to: string; status: number }[]>([]),
    }),
  );

  it('always schedules the next fetch in the future, within the allowed window', async () => {
    await fc.assert(
      fc.property(stateArb, outcomeArb, fc.integer(), (state, outcome, seed) => {
        const d = decideNextFetch(state, outcome, NOW, seededRandom(seed));
        const wait = secondsUntil(d.nextFetchAt);
        const hint = (outcome.retryAfterMs ?? 0) / 1000;
        // Never sooner than 90% of the minimum (jitter), never later than the cap + jitter
        // unless the server explicitly asked us to wait longer.
        expect(wait).toBeGreaterThanOrEqual(C.minIntervalSeconds * 0.9 - 1);
        expect(wait).toBeLessThanOrEqual(Math.max(C.maxIntervalSeconds * 1.1, hint) + 1);
        if (outcome.kind !== 'error') {
          expect(d.intervalSeconds).toBeGreaterThanOrEqual(C.minIntervalSeconds);
          expect(d.intervalSeconds).toBeLessThanOrEqual(C.maxIntervalSeconds);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('success always means active with zero failures; failure always counts up', async () => {
    await fc.assert(
      fc.property(stateArb, outcomeArb, (state, outcome) => {
        const d = decideNextFetch(state, outcome, NOW, noRandom);
        if (outcome.kind === 'error')
          expect(d.consecutiveFailures).toBe(state.consecutiveFailures + 1);
        else expect(d).toMatchObject({ healthState: 'active', consecutiveFailures: 0 });
        expect(d.transition === null).toBe(d.healthState === state.healthState);
      }),
      { numRuns: 2000 },
    );
  });

  it('backoff never decreases as failures accumulate', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 100 }), (n) => {
        expect(backoffSeconds(n + 1, C)).toBeGreaterThanOrEqual(backoffSeconds(n, C));
      }),
    );
  });
});
