import { createHash } from 'node:crypto';
import { politenessKey, type Fetcher } from '@colophon/fetcher';
import type { Counter } from '@colophon/observability';
import type { TokenBuckets } from '@colophon/rate-limit';
import type { Redis } from 'ioredis';
import type { PolitenessSettings } from '../processors/fetch';

export interface RedirectResolverDeps {
  fetcher: Fetcher;
  redis: Pick<Redis, 'get' | 'set'>;
  buckets: TokenBuckets;
  politeness: Pick<PolitenessSettings, 'domain' | 'sharedHost'>;
  /** Positive answers are kept this long. */
  cacheSeconds: number;
  /** Key prefix, so tests can share one Redis. */
  keyPrefix?: string;
  metrics?: Counter<'result'>;
}

/** Shorteners answer with a redirect; we never need more than the start of a body. */
const LOOKUP_MAX_BYTES = 64 * 1024;
/** "No redirect here" is remembered for a day, so a broken shortener isn't asked every time. */
const NEGATIVE_CACHE_SECONDS = 86_400;
/** Errors that mean the target itself is unusable, not just slow or large. */
const UNUSABLE = new Set(['blocked_ssrf', 'invalid_url', 'dns']);

/**
 * Resolves a shortener (t.co, bit.ly, …) to where it points, through the safe fetcher and
 * the same per-site politeness as feed fetches. Answers are cached in Redis. When a site's
 * allowance is used up, the link is simply left as it is this time (ADR 0010).
 */
export function createRedirectResolver(
  deps: RedirectResolverDeps,
): (url: string) => Promise<string | null> {
  const prefix = deps.keyPrefix ?? 'decloak:';
  return async (url) => {
    const key = `${prefix}${createHash('sha256').update(url).digest('base64url').slice(0, 32)}`;
    const cached = await deps.redis.get(key);
    if (cached !== null) {
      deps.metrics?.inc({ result: 'cached' });
      return cached || null;
    }

    const { key: site, tier } = politenessKey(url);
    const bucket = tier === 'shared-host' ? deps.politeness.sharedHost : deps.politeness.domain;
    const token = await deps.buckets.take({ name: `fetch-${tier}`, ...bucket }, site);
    if (!token.allowed) {
      deps.metrics?.inc({ result: 'throttled' });
      return null;
    }

    const result = await deps.fetcher.fetch({
      url,
      accept: 'text/html, */*;q=0.5',
      maxBodyBytes: LOOKUP_MAX_BYTES,
    });
    const last = result.redirects.at(-1)?.to ?? null;
    const usable = result.kind !== 'error' || !UNUSABLE.has(result.errorClass);
    const target = usable ? last : null;
    await deps.redis.set(
      key,
      target ?? '',
      'EX',
      target ? deps.cacheSeconds : NEGATIVE_CACHE_SECONDS,
    );
    deps.metrics?.inc({ result: target ? 'resolved' : 'unresolved' });
    return target;
  };
}
