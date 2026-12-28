import { SANITIZER_VERSION } from '@colophon/content';
import { reprocessJobId, type ContentJob, type ExtractJob } from '@colophon/contracts';
import { findEntriesToResanitize, findExtractionsToRedo, type CoreContext } from '@colophon/core';
import { EXTRACTOR_VERSION } from '@colophon/extractor';

export interface ReprocessQueues {
  content(jobs: { id: string; data: ContentJob }[]): Promise<void>;
  extract(jobs: { id: string; data: ExtractJob }[]): Promise<void>;
}

export interface ReprocessOptions {
  /** Entries per content job. */
  batchSize: number;
  /** Stop after queueing this many entries (the next sweep continues). */
  maxEntries: number;
  /** Only this feed's entries. */
  feedId?: number;
  /**
   * Re-sanitize every entry, even ones at the current version (after a tracker-list change
   * shipped without a version bump). Jobs get a fresh id so they aren't deduplicated away.
   */
  all?: boolean;
}

export interface ReprocessResult {
  contentEntries: number;
  contentJobs: number;
  extractJobs: number;
}

/**
 * Queues entries sanitized by an older version (or extracted by an older extractor, from
 * their snapshots). Job ids name the range and target version, so a sweep that runs again
 * before the jobs finish adds nothing.
 */
export async function queueReprocessing(
  core: CoreContext,
  queues: ReprocessQueues,
  options: ReprocessOptions,
): Promise<ReprocessResult> {
  const result: ReprocessResult = { contentEntries: 0, contentJobs: 0, extractJobs: 0 };
  // The largest Postgres integer: "below this version" then means every entry.
  const version = options.all ? 2_147_483_647 : SANITIZER_VERSION;
  const runTag = options.all ? core.clock.nowMs() : SANITIZER_VERSION;
  let afterId = 0;
  while (result.contentEntries < options.maxEntries) {
    const ids = await findEntriesToResanitize(core, {
      version,
      afterId,
      limit: Math.min(options.batchSize, options.maxEntries - result.contentEntries),
      ...(options.feedId === undefined ? {} : { feedId: options.feedId }),
    });
    const first = ids[0];
    const last = ids.at(-1);
    if (first === undefined || last === undefined) break;
    await queues.content([
      {
        id: reprocessJobId('content', first, last, runTag),
        data: { entryIds: ids, force: Boolean(options.all) },
      },
    ]);
    result.contentEntries += ids.length;
    result.contentJobs += 1;
    afterId = last;
  }

  afterId = 0;
  while (result.extractJobs < options.maxEntries) {
    const ids = await findExtractionsToRedo(core, {
      version: EXTRACTOR_VERSION,
      afterId,
      limit: options.batchSize,
      ...(options.feedId === undefined ? {} : { feedId: options.feedId }),
    });
    const last = ids.at(-1);
    if (last === undefined) break;
    await queues.extract(
      ids.map((entryId) => ({
        id: reprocessJobId('extract', entryId, entryId, EXTRACTOR_VERSION),
        data: { entryId, fromSnapshot: true },
      })),
    );
    result.extractJobs += ids.length;
    afterId = last;
  }
  return result;
}
