import type { Job } from 'bullmq';
import { JOBS } from '../queues';

/** Thrown for job names this processor does not handle; BullMQ marks the job failed. */
export class UnknownJobError extends Error {
  readonly code = 'unknown_job';
}

export interface SystemJobResult {
  ok: true;
  job: string;
}

/** Processor for the `system` queue. */
export function processSystemJob(job: Pick<Job, 'name'>): Promise<SystemJobResult> {
  switch (job.name) {
    case JOBS.system.noop:
      return Promise.resolve({ ok: true, job: job.name });
    default:
      return Promise.reject(new UnknownJobError(`Unknown system job: ${job.name}`));
  }
}
