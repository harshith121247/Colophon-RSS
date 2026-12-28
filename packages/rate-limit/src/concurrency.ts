import { createHash } from 'node:crypto';
import type { Clock } from '@colophon/contracts';
import type { Redis } from 'ioredis';

/**
 * Caps how many things run at once per key (e.g. open connections per website). Each
 * holder is a sorted-set member scored by its expiry, so a worker that crashes without
 * releasing frees its slot when the hold expires instead of blocking the key forever.
 *
 * KEYS[1] key · ARGV: nowMs, holdMs, limit, holderId → 1 if acquired, else 0.
 */
const ACQUIRE_LUA = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  return 0
end
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[2]), ARGV[4])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]) + 1000)
return 1
`;

export interface ConcurrencyLimiter {
  /** Takes a slot for `holderId` if fewer than `limit` are held. */
  acquire(key: string, holderId: string, limit: number, holdMs: number): Promise<boolean>;
  release(key: string, holderId: string): Promise<void>;
  /** Slots currently held (expired holds excluded). */
  held(key: string): Promise<number>;
}

export function createConcurrencyLimiter(options: {
  redis: Redis;
  clock: Clock;
  prefix?: string;
}): ConcurrencyLimiter {
  const prefix = options.prefix ?? 'cc:';
  const keyFor = (key: string) =>
    `${prefix}${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  return {
    async acquire(key, holderId, limit, holdMs) {
      const result = await options.redis.eval(
        ACQUIRE_LUA,
        1,
        keyFor(key),
        options.clock.nowMs(),
        holdMs,
        limit,
        holderId,
      );
      return result === 1;
    },
    async release(key, holderId) {
      await options.redis.zrem(keyFor(key), holderId);
    },
    async held(key) {
      return options.redis.zcount(keyFor(key), `(${String(options.clock.nowMs())}`, '+inf');
    },
  };
}
