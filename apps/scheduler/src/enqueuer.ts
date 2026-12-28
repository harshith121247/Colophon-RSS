import { JOBS } from '@colophon/contracts';
import type { Queue } from 'bullmq';
import type { FetchEnqueuer, ProcessEnqueuer } from './tick';

/** Retention for finished jobs; failed jobs are the dead-letter queue, kept for a week. */
export const FETCH_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 3600, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/** BullMQ-backed enqueuer. Job IDs are deterministic, so re-adding a job is a no-op. */
export function bullmqEnqueuer(queue: Queue): FetchEnqueuer {
  return {
    async enqueue(jobs) {
      await queue.addBulk(
        jobs.map((job) => ({
          name: JOBS.fetch.feed,
          data: job.data,
          opts: { ...FETCH_JOB_OPTIONS, jobId: job.id, priority: job.priority },
        })),
      );
    },
  };
}

/** Parse jobs: same retry and retention policy as fetch jobs. */
export function bullmqProcessEnqueuer(queue: Queue): ProcessEnqueuer {
  return {
    async enqueue(jobs) {
      await queue.addBulk(
        jobs.map((job) => ({
          name: JOBS.process.parseFeed,
          data: job.data,
          opts: { ...FETCH_JOB_OPTIONS, jobId: job.id },
        })),
      );
    },
  };
}

/** Relayed jobs of one kind (content, extract): same retry and retention policy. */
export function bullmqRelayEnqueuer(queue: Queue, name: string) {
  return async (jobs: { id: string; data: unknown }[]): Promise<void> => {
    await queue.addBulk(
      jobs.map((job) => ({ name, data: job.data, opts: { ...FETCH_JOB_OPTIONS, jobId: job.id } })),
    );
  };
}
