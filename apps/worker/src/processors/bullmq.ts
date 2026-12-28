import {
  contentJobSchema,
  extractJobSchema,
  fetchJobSchema,
  processJobSchema,
} from '@colophon/contracts';
import { DelayedError, type Job } from 'bullmq';
import { runContentJob, type ContentDeps, type ContentOutcome } from './content';
import { runExtractJob, type ExtractDeps, type ExtractOutcome } from './extract';
import { runFetchJob, type FetchDeps, type FetchJobOutcome } from './fetch';
import { runProcessJob, type ProcessDeps, type ProcessOutcome } from './process';

/**
 * Adapts `runFetchJob` to BullMQ. A deferred job is moved back to the delayed set (not
 * retried, not failed), which BullMQ signals with DelayedError.
 */
export function fetchProcessor(deps: FetchDeps) {
  return async (job: Job, token?: string): Promise<FetchJobOutcome> => {
    const data = fetchJobSchema.parse(job.data);
    const outcome = await runFetchJob(data, job.id ?? String(data.feedId), deps);
    if (outcome.status === 'deferred') {
      await job.moveToDelayed(deps.core.clock.nowMs() + outcome.delayMs, token);
      throw new DelayedError();
    }
    return outcome;
  };
}

/** Adapts `runProcessJob` to BullMQ. Infrastructure failures throw and are retried. */
export function processProcessor(deps: ProcessDeps) {
  return (job: Job): Promise<ProcessOutcome> =>
    runProcessJob(processJobSchema.parse(job.data), deps);
}

/** Adapts `runContentJob` to BullMQ. */
export function contentProcessor(deps: ContentDeps) {
  return (job: Job): Promise<ContentOutcome> =>
    runContentJob(contentJobSchema.parse(job.data), deps);
}

/** Adapts `runExtractJob` to BullMQ; a deferred job goes back to the delayed set. */
export function extractProcessor(deps: ExtractDeps) {
  return async (job: Job, token?: string): Promise<ExtractOutcome> => {
    const data = extractJobSchema.parse(job.data);
    const outcome = await runExtractJob(data, job.id ?? `extract-${String(data.entryId)}`, deps);
    if (outcome.status === 'deferred') {
      await job.moveToDelayed(deps.core.clock.nowMs() + outcome.delayMs, token);
      throw new DelayedError();
    }
    return outcome;
  };
}
