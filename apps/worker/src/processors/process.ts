import type { ProcessJob } from '@colophon/contracts';
import {
  ingestFeedDocument,
  recordParseFailure,
  type CoreContext,
  type IngestStats,
} from '@colophon/core';
import { parseFeed } from '@colophon/feed-normalizer';
import type { Counter, Histogram, Logger } from '@colophon/observability';
import type { RawPayloadStore } from '../storage/raw-payloads';

export interface ProcessMetrics {
  parses: Counter<'result' | 'detail'>;
  entries: Counter<'kind'>;
  reGuid: Counter;
  duration: Histogram<'result'>;
}

export interface ProcessDeps {
  core: CoreContext;
  store: RawPayloadStore;
  logger: Logger;
  metrics?: ProcessMetrics;
  maxRevisions?: number;
  /** Articles older than this are gone for good (the clean-up's limit). */
  articleDays?: number;
}

export type ProcessOutcome =
  | { status: 'ingested'; format: string; stats: IngestStats }
  | { status: 'parse_error'; reason: string }
  /** The raw body is gone (retention ran first); nothing to do. */
  | { status: 'missing_payload' };

/**
 * Parses one fetched document and ingests it (ADR 0009). Idempotent: running it twice ingests
 * the same document twice, which changes nothing the second time.
 */
export async function runProcessJob(job: ProcessJob, deps: ProcessDeps): Promise<ProcessOutcome> {
  const log = deps.logger.child({ feedId: job.feedId, outboxId: job.outboxId });
  const started = performance.now();
  const body = await deps.store.get(job.rawObjectKey);
  if (!body) {
    log.warn({ rawObjectKey: job.rawObjectKey }, 'raw payload missing; skipped');
    deps.metrics?.parses.inc({ result: 'missing_payload', detail: '' });
    return { status: 'missing_payload' };
  }

  const fetchedAt = new Date(job.fetchedAt);
  const parsed = parseFeed(body, { url: job.finalUrl, contentType: job.contentType, fetchedAt });
  if (!parsed.ok) {
    await recordParseFailure(deps.core, job.feedId);
    deps.metrics?.parses.inc({ result: 'error', detail: parsed.error.reason });
    deps.metrics?.duration.observe({ result: 'error' }, (performance.now() - started) / 1000);
    log.info({ reason: parsed.error.reason }, 'feed could not be parsed');
    return { status: 'parse_error', reason: parsed.error.reason };
  }

  const stats = await ingestFeedDocument(deps.core, job.feedId, parsed.feed, {
    fetchedAt,
    ...(deps.maxRevisions ? { maxRevisions: deps.maxRevisions } : {}),
    ...(deps.articleDays
      ? { ignoreBefore: new Date(fetchedAt.getTime() - deps.articleDays * 86_400_000) }
      : {}),
  });
  deps.metrics?.parses.inc({ result: 'ok', detail: parsed.feed.format });
  for (const kind of ['created', 'updated', 'unchanged', 'rematched'] as const) {
    if (stats[kind] > 0) deps.metrics?.entries.inc({ kind }, stats[kind]);
  }
  if (stats.reGuidSuspected) {
    deps.metrics?.reGuid.inc();
    log.warn(
      { rematched: stats.rematched, created: stats.created },
      'most entries looked new (re-GUID guard engaged)',
    );
  }
  deps.metrics?.duration.observe({ result: 'ok' }, (performance.now() - started) / 1000);
  log.info({ format: parsed.feed.format, ...stats }, 'feed ingested');
  return { status: 'ingested', format: parsed.feed.format, stats };
}
