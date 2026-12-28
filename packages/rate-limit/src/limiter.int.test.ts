import { FakeClock, describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RateLimitExceeded } from './errors';
import { createRateLimiter, type RateLimiter, type RateRule } from './limiter';

const MINUTE = 60_000;

describeIntegration('sliding-window rate limiter', () => {
  let redis: TestRedis | undefined;
  let client: Redis | undefined;
  let clock: FakeClock;
  let limiter: RateLimiter;
  let rule: RateRule;
  let n = 0;

  beforeAll(async () => {
    redis = await startTestRedis();
    client = new Redis(redis.url);
  }, 120_000);

  afterAll(async () => {
    await client?.quit();
    await redis?.stop();
  });

  beforeEach(() => {
    // Start exactly on a window boundary so the arithmetic below is easy to follow.
    clock = new FakeClock(Date.UTC(2026, 0, 1, 12, 0, 0));
    limiter = createRateLimiter({ redis: client!, clock, prefix: redis!.prefix });
    rule = { name: `test-${String((n += 1))}`, limit: 5, windowMs: MINUTE };
  });

  it('allows up to the limit, then blocks with a retry time', async () => {
    const decisions = [];
    for (let i = 0; i < 6; i++) decisions.push(await limiter.check(rule, 'k'));
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, true, true, true, false]);
    expect(decisions[4]?.remaining).toBe(0);
    expect(decisions[5]?.retryAfterMs).toBeGreaterThan(0);
  });

  it('does not count blocked requests', async () => {
    for (let i = 0; i < 20; i++) await limiter.check(rule, 'k');
    // 5 counted; after the window fully slides out, the full limit is available again.
    clock.advance(2 * MINUTE);
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await limiter.check(rule, 'k')).allowed);
    expect(results).toEqual([true, true, true, true, true, false]);
  });

  it('slides: old requests stop counting gradually, preventing boundary bursts', async () => {
    for (let i = 0; i < 5; i++) await limiter.check(rule, 'k');
    // Just after the boundary, almost all of the previous window still counts.
    clock.advance(MINUTE + 1_000);
    expect((await limiter.check(rule, 'k')).allowed).toBe(false);
    // Halfway through, half of the previous 5 (2.5) still count: 2 more fit.
    clock.set(Date.UTC(2026, 0, 1, 12, 1, 30));
    expect((await limiter.check(rule, 'k')).allowed).toBe(true);
    expect((await limiter.check(rule, 'k')).allowed).toBe(true);
    expect((await limiter.check(rule, 'k')).allowed).toBe(false);
  });

  it('reports a retry time after which a request is really allowed', async () => {
    for (let i = 0; i < 5; i++) await limiter.check(rule, 'k');
    const blocked = await limiter.check(rule, 'k');
    expect(blocked.allowed).toBe(false);
    clock.advance(blocked.retryAfterMs - 1);
    expect((await limiter.check(rule, 'k')).allowed).toBe(false);
    clock.advance(1);
    expect((await limiter.check(rule, 'k')).allowed).toBe(true);
  });

  it('keeps keys and rules independent', async () => {
    for (let i = 0; i < 5; i++) await limiter.check(rule, 'alice');
    expect((await limiter.check(rule, 'alice')).allowed).toBe(false);
    expect((await limiter.check(rule, 'bob')).allowed).toBe(true);
    const other = { ...rule, name: `${rule.name}-other` };
    expect((await limiter.check(other, 'alice')).allowed).toBe(true);
  });

  it('never stores the raw key in Redis', async () => {
    await limiter.check(rule, 'secret@example.test');
    const keys = await client!.keys(`${redis!.prefix}*`);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join(' ')).not.toContain('secret@example.test');
  });

  describe('consume', () => {
    it('throws RateLimitExceeded with the rule name when blocked', async () => {
      for (let i = 0; i < 5; i++) await limiter.consume(rule, 'k');
      await expect(limiter.consume(rule, 'k')).rejects.toMatchObject({
        name: 'RateLimitExceeded',
        code: 'rate_limited',
        rule: rule.name,
      });
      await expect(limiter.consume(rule, 'k')).rejects.toBeInstanceOf(RateLimitExceeded);
    });
  });

  it('reports every decision to onDecision', async () => {
    const seen: string[] = [];
    const observed = createRateLimiter({
      redis: client!,
      clock,
      prefix: redis!.prefix,
      onDecision: (name, allowed) => seen.push(`${name}:${allowed ? 'allowed' : 'blocked'}`),
    });
    const small = { ...rule, limit: 1 };
    await observed.check(small, 'k');
    await observed.check(small, 'k');
    expect(seen).toEqual([`${small.name}:allowed`, `${small.name}:blocked`]);
  });
});
