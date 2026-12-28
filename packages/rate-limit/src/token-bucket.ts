import { createHash } from 'node:crypto';
import type { Clock } from '@colophon/contracts';
import type { Redis } from 'ioredis';

/** A bucket holding up to `capacity` tokens, refilled continuously at `refillPerSecond`. */
export interface BucketSpec {
  name: string;
  capacity: number;
  refillPerSecond: number;
}

export interface TakeResult {
  allowed: boolean;
  /** Whole tokens left after this take. */
  tokens: number;
  /** When refused: how long until enough tokens will have refilled. */
  retryAfterMs: number;
}

/**
 * Token bucket, evaluated atomically in Redis. Unlike a sliding window it allows short
 * bursts up to `capacity` while holding a steady average rate, which is what per-domain
 * fetch politeness needs (Phase 3): the caller re-delays a job by `retryAfterMs` instead of
 * busy-waiting. Time comes from the caller's Clock.
 *
 * KEYS[1] key · ARGV: nowMs, capacity, refillPerMs, cost
 * Returns {allowed (0|1), tokens (floored), retryAfterMs}.
 */
const TOKEN_BUCKET_LUA = `
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local rate = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil then
  tokens = capacity
  ts = now
end
if now > ts then
  tokens = math.min(capacity, tokens + (now - ts) * rate)
  ts = now
end
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) / rate)
  if retry < 1 then retry = 1 end
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(ts))
-- Once full again the state is redundant; let it expire.
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate) + 1000)
return {allowed, math.floor(tokens), retry}
`;

export interface TokenBuckets {
  /** Takes `cost` tokens if available. Refused takes remove nothing. */
  take(spec: BucketSpec, key: string, cost?: number): Promise<TakeResult>;
}

export interface TokenBucketOptions {
  redis: Redis;
  clock: Clock;
  /** Prefix for every Redis key (tests use a unique one). */
  prefix?: string;
}

/** Keys are hashed, like the sliding-window limiter's. */
export function createTokenBuckets(options: TokenBucketOptions): TokenBuckets {
  const prefix = options.prefix ?? 'tb:';
  return {
    async take(spec, key, cost = 1) {
      if (!(spec.capacity > 0) || !(spec.refillPerSecond > 0)) {
        throw new RangeError(`Bucket ${spec.name}: capacity and refill rate must be positive.`);
      }
      if (cost > spec.capacity) {
        // Could never succeed; failing loudly beats re-delaying a job forever.
        throw new RangeError(`Bucket ${spec.name}: cost ${String(cost)} exceeds capacity.`);
      }
      const redisKey = `${prefix}${spec.name}:${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
      const [allowed, tokens, retryAfterMs] = (await options.redis.eval(
        TOKEN_BUCKET_LUA,
        1,
        redisKey,
        options.clock.nowMs(),
        spec.capacity,
        spec.refillPerSecond / 1000,
        cost,
      )) as [number, number, number];
      return { allowed: allowed === 1, tokens, retryAfterMs };
    },
  };
}
