import { FakeClock, describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTokenBuckets, type BucketSpec, type TokenBuckets } from './token-bucket';

describeIntegration('token buckets', () => {
  let redis: TestRedis | undefined;
  let client: Redis | undefined;
  let clock: FakeClock;
  let buckets: TokenBuckets;
  let spec: BucketSpec;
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
    clock = new FakeClock(Date.UTC(2026, 0, 1, 12, 0, 0));
    buckets = createTokenBuckets({ redis: client!, clock, prefix: redis!.prefix });
    // 3-token burst, one token back every 2 seconds.
    spec = { name: `tb-${String((n += 1))}`, capacity: 3, refillPerSecond: 0.5 };
  });

  it('allows a burst up to capacity, then refuses with an exact wait', async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await buckets.take(spec, 'example.com'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.tokens)).toEqual([2, 1, 0, 0]);
    expect(results[3]?.retryAfterMs).toBe(2000);
  });

  it('refills over time and never above capacity', async () => {
    for (let i = 0; i < 3; i++) await buckets.take(spec, 'k');
    clock.advance(1999);
    expect((await buckets.take(spec, 'k')).allowed).toBe(false);
    clock.advance(1);
    expect((await buckets.take(spec, 'k')).allowed).toBe(true);

    clock.advance(60 * 60_000); // an hour idle refills only to capacity
    const after = [];
    for (let i = 0; i < 4; i++) after.push((await buckets.take(spec, 'k')).allowed);
    expect(after).toEqual([true, true, true, false]);
  });

  it('does not spend tokens on a refused take', async () => {
    await buckets.take(spec, 'k', 2);
    const refused = await buckets.take(spec, 'k', 2);
    expect(refused).toMatchObject({ allowed: false, tokens: 1, retryAfterMs: 2000 });
    clock.advance(2000);
    expect((await buckets.take(spec, 'k', 2)).allowed).toBe(true);
  });

  it('keeps keys independent and stores them hashed', async () => {
    for (let i = 0; i < 3; i++) await buckets.take(spec, 'a.example');
    expect((await buckets.take(spec, 'a.example')).allowed).toBe(false);
    expect((await buckets.take(spec, 'b.example')).allowed).toBe(true);
    const keys = await client!.keys(`${redis!.prefix}${spec.name}:*`);
    expect(keys.length).toBe(2);
    expect(keys.join(' ')).not.toContain('example');
  });

  it('rejects impossible specs instead of waiting forever', async () => {
    await expect(buckets.take(spec, 'k', 4)).rejects.toThrow(RangeError);
    await expect(buckets.take({ ...spec, refillPerSecond: 0 }, 'k')).rejects.toThrow(RangeError);
  });
});
