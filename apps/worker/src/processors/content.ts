import {
  SANITIZER_VERSION,
  sanitizeHtml,
  type ExtractedLink,
  type RemovalReport,
  type SanitizeOptions,
} from '@colophon/content';
import type { ContentJob, LiveNotice } from '@colophon/contracts';
import {
  loadContentSources,
  saveSanitizedEntry,
  type ContentSource,
  type CoreContext,
} from '@colophon/core';
import { shouldExtract } from '@colophon/extractor';
import type { Counter, Histogram, Logger } from '@colophon/observability';

export interface ContentMetrics {
  entries: Counter<'result'>;
  removed: Counter<'kind'>;
  duration: Histogram;
}

export interface ContentDeps {
  core: CoreContext;
  logger: Logger;
  /** Signs image URLs for the proxy. */
  signImage: (url: string) => string | null;
  /** Unwraps shorteners (cached, polite); optional so tools and tests can run offline. */
  resolveRedirect?: (url: string) => Promise<string | null>;
  metrics?: ContentMetrics;
  /** Publishes a live-update notice; absent in tools and tests that don't need one. */
  announce?: (notice: LiveNotice) => Promise<void>;
}

export interface ContentOutcome {
  sanitized: number;
  /** Already at the current sanitizer version (a duplicate or retried job). */
  current: number;
  /** Changed by a newer ingest since it was read; that ingest queued its own job. */
  stale: number;
  extractionsQueued: number;
  /** Feeds with entries readers can see for the first time (announced as live updates). */
  newlyVisibleFeedIds: number[];
}

const EMPTY_REPORT: RemovalReport = {
  elementsRemoved: 0,
  trackersRemoved: 0,
  linksDecloaked: 0,
  paramsStripped: 0,
  embedsBlocked: 0,
};

function addReports(...reports: RemovalReport[]): RemovalReport {
  const total = { ...EMPTY_REPORT };
  for (const report of reports) {
    for (const key of Object.keys(total) as (keyof RemovalReport)[]) total[key] += report[key];
  }
  return total;
}

function mergeLinks(...lists: ExtractedLink[][]): ExtractedLink[] {
  const links = new Map<string, ExtractedLink>();
  for (const link of lists.flat())
    if (!links.has(link.normalizedUrl)) links.set(link.normalizedUrl, link);
  return [...links.values()];
}

/**
 * Sanitizes a batch of entries: feed summary and content, plus any earlier full text so a
 * new sanitizer version reaches it too. Idempotent: entries already at the current version
 * are skipped unless the job is forced (the reprocess command).
 */
export async function runContentJob(job: ContentJob, deps: ContentDeps): Promise<ContentOutcome> {
  const outcome: ContentOutcome = {
    sanitized: 0,
    current: 0,
    stale: 0,
    extractionsQueued: 0,
    newlyVisibleFeedIds: [],
  };
  const newlyVisible = new Set<number>();
  const sources = await loadContentSources(deps.core, job.entryIds);
  for (const source of sources) {
    if (!job.force && source.sanitizerVersion >= SANITIZER_VERSION) {
      outcome.current++;
      deps.metrics?.entries.inc({ result: 'current' });
      continue;
    }
    const started = performance.now();
    const result = await sanitizeEntry(source, deps);
    deps.metrics?.duration.observe((performance.now() - started) / 1000);
    deps.metrics?.entries.inc({ result: result.saved });
    if (result.saved === 'stale') {
      outcome.stale++;
      continue;
    }
    outcome.sanitized++;
    // Version 0 entries are hidden from readers until now (ADR 0010).
    if (source.sanitizerVersion === 0) newlyVisible.add(source.feedId);
    if (result.requestedExtraction) outcome.extractionsQueued++;
    for (const kind of Object.keys(result.report) as (keyof RemovalReport)[]) {
      const n = result.report[kind];
      if (n > 0) deps.metrics?.removed.inc({ kind }, n);
    }
  }
  outcome.newlyVisibleFeedIds = [...newlyVisible];
  if (newlyVisible.size > 0 && deps.announce) {
    // A missed notice only delays what a reader sees; it must never fail the job.
    await deps
      .announce({ type: 'entries', feedIds: outcome.newlyVisibleFeedIds })
      .catch((err: unknown) => {
        deps.logger.warn({ err }, 'live update not published');
      });
  }
  deps.logger.debug({ entries: job.entryIds.length, ...outcome }, 'content job done');
  return outcome;
}

/** Pages of a feed nobody follows are only visited while they are news. */
const UNFOLLOWED_DAYS = 7;
const worthVisiting = (s: ContentSource, nowMs: number) =>
  s.subscriberCount > 0 ||
  s.publishedAt === null ||
  s.publishedAt.getTime() > nowMs - UNFOLLOWED_DAYS * 86_400_000;

async function sanitizeEntry(source: ContentSource, deps: ContentDeps) {
  const options: SanitizeOptions = {
    signImage: deps.signImage,
    ...(deps.resolveRedirect ? { resolveRedirect: deps.resolveRedirect } : {}),
  };
  const summary = await sanitizeHtml(source.sourceSummaryHtml, options);
  const content = await sanitizeHtml(source.sourceContentHtml, options);
  // Earlier full text was sanitized by an older version; its links were resolved then.
  const extracted = source.extractedHtml
    ? await sanitizeHtml(source.extractedHtml, { signImage: deps.signImage })
    : null;

  const best = content.text ? content : summary;
  const requestExtraction =
    source.extractionStatus === null &&
    worthVisiting(source, deps.core.clock.nowMs()) &&
    shouldExtract(source.fullTextMode, {
      url: source.url,
      wordCount: best.wordCount,
      text: best.text,
    });
  const report = addReports(summary.report, content.report);

  const saved = await saveSanitizedEntry(deps.core, {
    entryId: source.id,
    contentHash: source.contentHash,
    sanitizerVersion: SANITIZER_VERSION,
    summaryHtml: summary.html || null,
    contentHtml: content.html || null,
    ...(extracted ? { extractedHtml: extracted.html || null } : {}),
    wordCount: Math.max(best.wordCount, extracted?.wordCount ?? 0),
    removalReport: report,
    links: mergeLinks(content.links, summary.links, extracted?.links ?? []),
    requestExtraction,
    // An extraction that came out empty doesn't hide the feed's own text from search.
    searchText: {
      summary: summary.text,
      body: extracted && extracted.text !== '' ? extracted.text : content.text,
    },
  });
  return { saved, report, requestedExtraction: saved === 'saved' && requestExtraction };
}
