import type { FetchJob, Random } from '@colophon/contracts';
import {
  extendClaim,
  isClaimCurrent,
  recordFetchResult,
  type CoreContext,
  type FetchOutcome,
  type FetchReport,
  type ScheduleConfig,
} from '@colophon/core';
import {
  politenessKey,
  type FetchResult,
  type Fetcher,
  type PolitenessTier,
} from '@colophon/fetcher';
import type { Counter, Histogram, Logger } from '@colophon/observability';
import type { ConcurrencyLimiter, TokenBuckets } from '@colophon/rate-limit';
import { rawPayloadKey, type RawPayloadStore } from '../storage/raw-payloads';

export interface BucketSettings {
  capacity: number;
  refillPerSecond: number;
}

export interface PolitenessSettings {
  domain: BucketSettings;
  sharedHost: BucketSettings;
  /** Open fetches allowed at once against one site. */
  perSiteConcurrency: number;
  /** Concurrency slot lifetime, so a crashed worker never blocks a site for long. */
  holdMs: number;
  /** Wait before retrying when a site is at its concurrency cap. */
  busyRetryMs: number;
}

export interface FetchMetrics {
  fetches: Counter<'result' | 'error_class'>;
  duration: Histogram<'result'>;
  throttled: Counter<'reason' | 'tier'>;
}

export interface FetchDeps {
  core: CoreContext;
  fetcher: Fetcher;
  buckets: TokenBuckets;
  concurrency: ConcurrencyLimiter;
  store: RawPayloadStore;
  random: Random;
  politeness: PolitenessSettings;
  /** How long to keep a deferred job's claim alive beyond its delay. */
  leaseSeconds: number;
  logger: Logger;
  schedule?: ScheduleConfig;
  metrics?: FetchMetrics;
}

export type FetchJobOutcome =
  /** The claim was taken over; nothing was fetched. */
  | { status: 'stale' }
  /** The site's allowance is used up; run again after `delayMs`. */
  | { status: 'deferred'; delayMs: number; reason: 'rate' | 'busy' }
  | { status: 'recorded'; result: FetchResult['kind']; errorClass?: string };

function toOutcome(result: FetchResult): FetchOutcome {
  const redirects = result.redirects.map(({ to, status }) => ({ to, status }));
  if (result.kind === 'error') {
    return {
      kind: 'error',
      errorClass: result.errorClass,
      status: result.status,
      retryAfterMs: result.hints.retryAfterMs,
      redirects,
    };
  }
  return {
    kind: result.kind === 'ok' ? 'changed' : 'unchanged',
    cacheMaxAgeMs: result.hints.cacheMaxAgeMs,
    retryAfterMs: result.hints.retryAfterMs,
    redirects,
  };
}

/**
 * Runs one fetch job. Idempotent: a job whose claim is no longer current does nothing, so
 * a retried or duplicated job can never record twice. Politeness never busy-waits: when a
 * site has no tokens or no free slot, the job is deferred and its claim extended.
 */
export async function runFetchJob(
  job: FetchJob,
  holderId: string,
  deps: FetchDeps,
): Promise<FetchJobOutcome> {
  const { core, logger } = deps;
  const log = logger.child({ feedId: job.feedId, jobId: holderId });
  if (!(await isClaimCurrent(core, job))) {
    log.debug('stale fetch job skipped');
    return { status: 'stale' };
  }

  const { key: site, tier } = politenessKey(job.fetchUrl);
  const defer = async (delayMs: number, reason: 'rate' | 'busy', siteTier: PolitenessTier) => {
    // Jitter spreads deferred jobs so they do not all wake at the same instant.
    const wait = Math.ceil(delayMs * (1 + 0.25 * deps.random.next()));
    deps.metrics?.throttled.inc({ reason, tier: siteTier });
    const kept = await extendClaim(core, {
      feedId: job.feedId,
      claimToken: job.claimToken,
      untilMs: core.clock.nowMs() + wait + deps.leaseSeconds * 1000,
    });
    if (!kept) return { status: 'stale' } as const;
    log.debug({ domain: site, wait, reason }, 'fetch deferred for politeness');
    return { status: 'deferred', delayMs: wait, reason } as const;
  };

  const bucket = tier === 'shared-host' ? deps.politeness.sharedHost : deps.politeness.domain;
  const token = await deps.buckets.take({ name: `fetch-${tier}`, ...bucket }, site);
  if (!token.allowed) return defer(token.retryAfterMs, 'rate', tier);

  const slot = await deps.concurrency.acquire(
    site,
    holderId,
    deps.politeness.perSiteConcurrency,
    deps.politeness.holdMs,
  );
  if (!slot) return defer(deps.politeness.busyRetryMs, 'busy', tier);

  let result: FetchResult;
  try {
    result = await deps.fetcher.fetch({
      url: job.fetchUrl,
      etag: job.etag,
      lastModified: job.lastModified,
      previousBodyHash: job.bodyHash,
      subscriberCount: job.subscriberCount,
    });
  } finally {
    await deps.concurrency.release(site, holderId);
  }

  const fetchedAt = core.clock.now();
  const report: FetchReport = {
    feedId: job.feedId,
    claimToken: job.claimToken,
    outcome: toOutcome(result),
    statusCode: result.kind === 'error' ? result.status : result.status,
    durationMs: result.durationMs,
    etag: result.kind === 'error' ? null : result.etag,
    lastModified: result.kind === 'error' ? null : result.lastModified,
  };
  if (result.kind === 'ok') {
    const rawObjectKey = rawPayloadKey(job.feedId, fetchedAt, result.bodyHash);
    await deps.store.put(rawObjectKey, result.body, result.contentType);
    report.content = {
      bodyHash: result.bodyHash,
      rawObjectKey,
      contentType: result.contentType,
      finalUrl: result.finalUrl,
      bytes: result.body.length,
    };
  }

  const recorded = await recordFetchResult(core, report, deps.random, deps.schedule);
  const errorClass = result.kind === 'error' ? result.errorClass : '';
  deps.metrics?.fetches.inc({ result: result.kind, error_class: errorClass });
  deps.metrics?.duration.observe({ result: result.kind }, result.durationMs / 1000);
  if (recorded.status === 'stale') return { status: 'stale' };
  log.info(
    {
      domain: site,
      result: result.kind,
      errorClass: errorClass || undefined,
      health: recorded.decision.healthState,
      nextFetchAt: recorded.decision.nextFetchAt,
    },
    'feed fetched',
  );
  return {
    status: 'recorded',
    result: result.kind,
    ...(result.kind === 'error' ? { errorClass: result.errorClass } : {}),
  };
}
