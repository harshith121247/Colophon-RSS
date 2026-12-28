import type { ExtractJob, Random } from '@colophon/contracts';
import { loadContentSources, saveExtraction, type CoreContext } from '@colophon/core';
import type { ExtractionStatus } from '@colophon/db';
import { EXTRACTOR_VERSION, extractArticle } from '@colophon/extractor';
import { politenessKey, type Fetcher } from '@colophon/fetcher';
import type { Counter, Histogram, Logger } from '@colophon/observability';
import type { ConcurrencyLimiter, TokenBuckets } from '@colophon/rate-limit';
import { snapshotKey, type RawPayloadStore } from '../storage/raw-payloads';
import type { PolitenessSettings } from './fetch';

export interface ExtractMetrics {
  extractions: Counter<'result'>;
  duration: Histogram<'result'>;
}

export interface ExtractDeps {
  core: CoreContext;
  fetcher: Fetcher;
  buckets: TokenBuckets;
  concurrency: ConcurrencyLimiter;
  politeness: PolitenessSettings;
  /** Page snapshots (object storage, `snapshots/` prefix). */
  snapshots: RawPayloadStore;
  signImage: (url: string) => string | null;
  resolveRedirect?: (url: string) => Promise<string | null>;
  random: Random;
  logger: Logger;
  metrics?: ExtractMetrics;
}

export type ExtractOutcome =
  | { status: 'skipped'; reason: 'gone' | 'no_url' | 'done' | 'no_snapshot' }
  | { status: 'deferred'; delayMs: number }
  | { status: 'recorded'; result: ExtractionStatus };

const PAGE_ACCEPT = 'text/html, application/xhtml+xml;q=0.9, */*;q=0.1';

/** Text from a body: HTTP charset, then <meta charset>, then UTF-8. */
export function decodeHtml(body: Buffer, contentType: string | null): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(
    body.subarray(0, 2048).toString('latin1'),
  )?.[1];
  for (const label of [fromHeader, fromMeta]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(body);
    } catch {
      // Unknown label: try the next source.
    }
  }
  return new TextDecoder('utf-8').decode(body);
}

function isHtml(contentType: string | null, body: Buffer): boolean {
  if (contentType) return /html/i.test(contentType);
  return /^\s*</.test(body.subarray(0, 64).toString('latin1'));
}

/**
 * Fetches and extracts the whole article for one entry. Idempotent: an entry that already
 * has an outcome is skipped, unless the job redoes it from a snapshot after an extractor
 * upgrade. Politeness never busy-waits: without a token or slot the job is deferred.
 */
export async function runExtractJob(
  job: ExtractJob,
  holderId: string,
  deps: ExtractDeps,
): Promise<ExtractOutcome> {
  const log = deps.logger.child({ entryId: job.entryId, jobId: holderId });
  const [source] = await loadContentSources(deps.core, [job.entryId]);
  if (!source) return { status: 'skipped', reason: 'gone' };
  if (!source.url) return { status: 'skipped', reason: 'no_url' };
  const done = job.fromSnapshot
    ? (source.extractorVersion ?? 0) >= EXTRACTOR_VERSION
    : source.extractionStatus !== null;
  if (done) return { status: 'skipped', reason: 'done' };

  let html: string;
  let pageUrl = source.url;
  let newSnapshot: string | undefined;
  const started = performance.now();

  if (job.fromSnapshot) {
    const stored = source.snapshotKey ? await deps.snapshots.get(source.snapshotKey) : null;
    if (!stored) return { status: 'skipped', reason: 'no_snapshot' };
    html = decodeHtml(stored, null);
  } else {
    const { key: site, tier } = politenessKey(source.url);
    const bucket = tier === 'shared-host' ? deps.politeness.sharedHost : deps.politeness.domain;
    const token = await deps.buckets.take({ name: `fetch-${tier}`, ...bucket }, site);
    const slot = token.allowed
      ? await deps.concurrency.acquire(
          site,
          holderId,
          deps.politeness.perSiteConcurrency,
          deps.politeness.holdMs,
        )
      : false;
    if (!slot) {
      const base = token.allowed ? deps.politeness.busyRetryMs : token.retryAfterMs;
      return { status: 'deferred', delayMs: Math.ceil(base * (1 + 0.25 * deps.random.next())) };
    }
    let result;
    try {
      result = await deps.fetcher.fetch({ url: source.url, accept: PAGE_ACCEPT });
    } finally {
      await deps.concurrency.release(site, holderId);
    }
    if (result.kind !== 'ok') {
      log.info(
        { domain: site, error: result.kind === 'error' ? result.errorClass : result.kind },
        'article fetch failed',
      );
      return record(deps, job.entryId, { status: 'failed' }, started);
    }
    if (!isHtml(result.contentType, result.body)) {
      // A link to a PDF, an MP3, an image: nothing to extract.
      return record(deps, job.entryId, { status: 'skipped' }, started);
    }
    html = decodeHtml(result.body, result.contentType);
    pageUrl = result.finalUrl;
    // Copies of pages nobody follows would fill the disk for nothing.
    if (source.subscriberCount > 0) {
      newSnapshot = snapshotKey(job.entryId, deps.core.clock.now());
      await deps.snapshots.put(newSnapshot, result.body, result.contentType);
    }
  }

  const feedHtml = source.contentHtml ?? source.summaryHtml ?? '';
  const outcome = await extractArticle(
    { html, url: pageUrl, feedText: feedHtml.replace(/<[^>]+>/g, ' ') },
    {
      signImage: deps.signImage,
      ...(deps.resolveRedirect ? { resolveRedirect: deps.resolveRedirect } : {}),
    },
  );
  if (outcome.status !== 'ok')
    log.debug({ status: outcome.status, reason: outcome.reason }, 'no article extracted');
  return record(
    deps,
    job.entryId,
    outcome.status === 'ok'
      ? {
          status: 'ok',
          extractedHtml: outcome.html,
          wordCount: outcome.wordCount,
          lang: outcome.lang,
          links: outcome.links,
          text: outcome.text,
          pageImage: outcome.image ?? null,
        }
      : { status: outcome.status, pageImage: outcome.image ?? null },
    started,
    newSnapshot,
  );
}

async function record(
  deps: ExtractDeps,
  entryId: number,
  result: { status: ExtractionStatus } & Partial<{
    extractedHtml: string;
    wordCount: number;
    lang: string | null;
    links: { normalizedUrl: string; targetDomain: string; anchorText: string | null }[];
    text: string;
    pageImage: string | null;
  }>,
  started: number,
  newSnapshot?: string,
): Promise<ExtractOutcome> {
  await saveExtraction(deps.core, {
    entryId,
    extractorVersion: EXTRACTOR_VERSION,
    ...result,
    ...(newSnapshot ? { snapshotKey: newSnapshot } : {}),
  });
  deps.metrics?.extractions.inc({ result: result.status });
  deps.metrics?.duration.observe({ result: result.status }, (performance.now() - started) / 1000);
  return { status: 'recorded', result: result.status };
}
