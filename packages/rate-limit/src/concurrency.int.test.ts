import { FakeClock, describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createConcurrencyLimiter, type ConcurrencyLimiter } from './concurrency';

describeIntegration('concurrency limiter', () => {
  let redis: TestRedis | undefined;
  let client: Redis | undefined;
  let clock: FakeClock;
  let limiter: ConcurrencyLimiter;
  let n = 0;
  let key: string;

  beforeAll(async () => {
    redis = await startTestRedis();
    client = new Redis(redis.url);
  }, 120_000);

  afterAll(async () => {
    await client?.quit();
    await redis?.stop();
  });

  beforeEach(() => {
    clock = new FakeClock(Date.UTC(2026, 0, 1));
    limiter = createConcurrencyLimiter({ redis: client!, clock, prefix: redis!.prefix });
    key = `site-${String((n += 1))}.example`;
  });

  it('admits up to the limit and frees a slot on release', async () => {
    expect(await limiter.acquire(key, 'a', 2, 60_000)).toBe(true);
    expect(await limiter.acquire(key, 'b', 2, 60_000)).toBe(true);
    expect(await limiter.acquire(key, 'c', 2, 60_000)).toBe(false);
    expect(await limiter.held(key)).toBe(2);
    await limiter.release(key, 'a');
    expect(await limiter.acquire(key, 'c', 2, 60_000)).toBe(true);
  });

  it('frees the slot of a holder that crashed once its hold expires', async () => {
    expect(await limiter.acquire(key, 'crashed', 1, 60_000)).toBe(true);
    clock.advance(59_999);
    expect(await limiter.acquire(key, 'next', 1, 60_000)).toBe(false);
    clock.advance(2);
    expect(await limiter.acquire(key, 'next', 1, 60_000)).toBe(true);
  });

  it('never admits more than the limit under concurrent acquires', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => limiter.acquire(key, `h${String(i)}`, 3, 60_000)),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it('keeps keys independent', async () => {
    expect(await limiter.acquire(key, 'a', 1, 60_000)).toBe(true);
    expect(await limiter.acquire(`${key}.other`, 'a', 1, 60_000)).toBe(true);
  });
});
