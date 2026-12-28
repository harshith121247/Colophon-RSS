/**
 * @colophon/contracts — Zod schemas and inferred types shared by the API and the web app,
 * plus the runtime primitives (`Clock`, `Random`) that every package may depend on.
 */
export type { Clock, Random } from './runtime';
export { systemClock, systemRandom } from './runtime';
export { createIdGenerator, type IdGenerator } from './ids';
export { QuotaExceeded, assertWithinQuota } from './quota';

export const packageInfo = {
  name: '@colophon/contracts',
  implemented: false,
} as const;
export {
  JOBS,
  QUEUES,
  fetchJobId,
  fetchJobSchema,
  contentJobSchema,
  extractJobSchema,
  outboxJobId,
  reprocessJobId,
  type ContentJob,
  type ExtractJob,
  processJobSchema,
  type FetchJob,
  type ProcessJob,
  type QueueName,
  importJobSchema,
  type ImportJob,
} from './queues';
export * from './reader';
export * from './live';
export * from './account';
export * from './catalog';
export * from './returning';
export * from './admin';
