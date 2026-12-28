import { createHash } from 'node:crypto';
import type { Clock } from '@colophon/contracts';
import type { Redis } from 'ioredis';
import { RateLimitExceeded } from './errors';

/** "At most `limit` requests per `windowMs`", identified by `name`. */
export interface RateRule {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateDecision {
  allowed: boolean;
  /** Requests left in the current window (0 when blocked). */
  remaining: number;
  /** When blocked: how long until a request would be allowed again. */
  retryAfterMs: number;
}

/**
 * Sliding-window counter, evaluated atomically in Redis.
 *
 * Counts live in fixed windows; the effective count is the current window plus the
 * previous window weighted by how much of it still overlaps the sliding window. This stops
 * the "2× burst at the window boundary" of plain fixed windows, at O(1) memory per key.
 * Time comes from the caller (the injected Clock), so tests are deterministic.
 *
 * KEYS[1] base key · ARGV: nowMs, windowMs, limit, cost
 * Returns {allowed (0|1), remaining, retryAfterMs}.
 */
const SLIDING_WINDOW_LUA = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local current = math.floor(now / window)
local into = now - current * window
local curKey = KEYS[1] .. ':' .. current
local prevKey = KEYS[1] .. ':' .. (current - 1)
local cur = tonumber(redis.call('GET', curKey) or '0')
local prev = tonumber(redis.call('GET', prevKey) or '0')
local weighted = prev * (window - into) / window + cur
if weighted + cost <= limit then
  redis.call('INCRBY', curKey, cost)
  redis.call('PEXPIRE', curKey, window * 2)
  return {1, math.floor(limit - weighted - cost), 0}
end
-- Blocked. Find when enough of the previous window will have slid out.
local retry
local room = limit - cur - cost
if room >= 0 and prev > 0 then
  -- need prev * (window - t) / window <= room, i.e. t >= window * (1 - room / prev)
  retry = math.ceil(window * (1 - room / prev)) - into
else
  -- The current window alone is full: wait for it to become the previous one and decay.
  local room2 = limit - cost
  local wait = 0
  if cur > 0 and room2 < cur then
    wait = math.ceil(window * (1 - room2 / cur))
  end
  retry = (window - into) + wait
end
if retry < 1 then retry = 1 end
return {0, 0, retry}
`;

export interface RateLimiter {
  /** Counts one request and reports whether it is allowed. Blocked requests are not counted. */
  check(rule: RateRule, key: string, cost?: number): Promise<RateDecision>;
  /** Like check, but throws RateLimitExceeded when blocked. */
  consume(rule: RateRule, key: string, cost?: number): Promise<void>;
}

export interface RateLimiterOptions {
  redis: Redis;
  clock: Clock;
  /** Prefix for every Redis key (tests use a unique one). */
  prefix?: string;
  /** Called after every decision, e.g. to count allowed/blocked requests in metrics. */
  onDecision?: (rule: string, allowed: boolean) => void;
}

/**
 * Keys are hashed, so identifiers such as email addresses or IPs are never stored in Redis
 * in readable form.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const prefix = options.prefix ?? 'rl:';
  const redisKey = (rule: RateRule, key: string) =>
    `${prefix}${rule.name}:${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;

  async function check(rule: RateRule, key: string, cost = 1): Promise<RateDecision> {
    const result = (await options.redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      redisKey(rule, key),
      options.clock.nowMs(),
      rule.windowMs,
      rule.limit,
      cost,
    )) as [number, number, number];
    const [allowed, remaining, retryAfterMs] = result;
    options.onDecision?.(rule.name, allowed === 1);
    return { allowed: allowed === 1, remaining: Math.max(0, remaining), retryAfterMs };
  }

  return {
    check,
    async consume(rule, key, cost) {
      const decision = await check(rule, key, cost);
      if (!decision.allowed) throw new RateLimitExceeded(rule.name, decision.retryAfterMs);
    },
  };
}
