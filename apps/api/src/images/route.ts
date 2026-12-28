import { createHash } from 'node:crypto';
import { sniffImageType, verifyImageRequest, type ImageProxyKey } from '@colophon/content';
import type { Clock } from '@colophon/contracts';
import { DomainError } from '@colophon/core';
import type { Fetcher } from '@colophon/fetcher';
import type { Counter } from '@colophon/observability';
import type { RateLimiter } from '@colophon/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { RateRules } from '../rules';
import { IMAGE_CACHE_PREFIX, type CachedImage, type ImageCache } from './cache';

export interface ImageProxyDeps {
  keys: readonly ImageProxyKey[];
  cache: ImageCache;
  fetcher: Fetcher;
  redis: Pick<Redis, 'set' | 'exists' | 'del'>;
  limiter: RateLimiter;
  rules: RateRules;
  clock: Clock;
  maxBytes: number;
  cacheDays: number;
  /** Prefix for Redis keys (tests use a unique one). */
  keyPrefix?: string;
  metrics?: Counter<'result'>;
}

const params = z.object({
  keyId: z.string().min(1).max(16),
  sig: z.string().min(1).max(64),
  encoded: z.string().min(1).max(8192),
});

const ACCEPT = 'image/avif, image/webp, image/png, image/jpeg, image/gif;q=0.9, */*;q=0.1';
/** After an upstream failure the image isn't asked for again for this long. */
const FAILURE_TTL_SECONDS = 600;
/** Another process is fetching this image: wait for it this long before fetching anyway. */
const LOCK_MS = 15_000;
const LOCK_POLL_MS = 150;

const notAvailable = () => new DomainError('not_found', 'This image is not available.');

/**
 * `GET /api/img/:keyId/:sig/:encoded`: serves remote article images from our own origin, so
 * readers' browsers never contact the image's site (CLAUDE.md §5). Only URLs we signed are
 * served; bytes are type-checked by their content; SVG is refused; responses carry a
 * sandboxing CSP. A popular image is fetched once and cached (ADR 0010).
 */
export function registerImageRoutes(app: FastifyInstance, deps: ImageProxyDeps): void {
  const prefix = deps.keyPrefix ?? '';
  const inFlight = new Map<string, Promise<CachedImage | null>>();
  const count = (result: string) => deps.metrics?.inc({ result });

  async function fetchImage(
    url: string,
    cacheKey: string,
    hash: string,
  ): Promise<CachedImage | null> {
    const failedKey = `${prefix}imgfail:${hash}`;
    if (await deps.redis.exists(failedKey)) return null;

    // Across processes: one fetches, the others wait briefly for its result in the cache.
    const lockKey = `${prefix}imglock:${hash}`;
    const locked = await deps.redis.set(lockKey, '1', 'PX', LOCK_MS, 'NX');
    if (!locked) {
      for (let waited = 0; waited < LOCK_MS; waited += LOCK_POLL_MS) {
        await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
        const ready = await deps.cache.get(cacheKey);
        if (ready) return ready;
      }
    }
    try {
      const result = await deps.fetcher.fetch({ url, accept: ACCEPT, maxBodyBytes: deps.maxBytes });
      const type = result.kind === 'ok' ? sniffImageType(result.body) : null;
      if (result.kind !== 'ok' || !type) {
        count(result.kind === 'ok' ? 'refused_type' : 'upstream_error');
        await deps.redis.set(failedKey, '1', 'EX', FAILURE_TTL_SECONDS);
        return null;
      }
      const image = { body: result.body, type, fetchedAtMs: deps.clock.nowMs() };
      await deps.cache.put(cacheKey, image);
      count('fetched');
      return image;
    } finally {
      if (locked) await deps.redis.del(lockKey);
    }
  }

  app.get(
    '/api/img/:keyId/:sig/:encoded',
    // Has its own, larger per-IP limit: one article page can show dozens of images.
    { config: { auth: 'public', skipApiRateLimit: true }, schema: { params } },
    async (request, reply) => {
      await deps.limiter.consume(deps.rules.imagesIp, request.ip);
      const { keyId, sig, encoded } = request.params as z.infer<typeof params>;
      const url = verifyImageRequest(deps.keys, keyId, sig, encoded);
      if (!url) {
        count('bad_signature');
        throw notAvailable();
      }

      const hash = createHash('sha256').update(url).digest('hex');
      const cacheKey = `${IMAGE_CACHE_PREFIX}${hash}`;
      const maxAgeMs = deps.cacheDays * 86_400_000;
      let image = await deps.cache.get(cacheKey);
      if (image && deps.clock.nowMs() - image.fetchedAtMs < maxAgeMs) {
        count('cached');
      } else {
        // Within this process, 100 readers opening one image share a single fetch.
        let pending = inFlight.get(cacheKey);
        if (!pending) {
          pending = fetchImage(url, cacheKey, hash).finally(() => inFlight.delete(cacheKey));
          inFlight.set(cacheKey, pending);
        }
        image = await pending;
      }
      if (!image) throw notAvailable();

      return reply
        .header('content-type', image.type)
        .header(
          'cache-control',
          `public, max-age=${String(Math.floor(maxAgeMs / 1000))}, immutable`,
        )
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'same-origin')
        .header('content-disposition', 'inline')
        .send(image.body);
    },
  );
}
