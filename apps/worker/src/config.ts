import {
  authEnv,
  baseEnv,
  databaseEnv,
  imageProxyEnv,
  limitsEnv,
  loadConfig,
  mailEnv,
  objectStorageEnv,
  opsEnv,
  redisEnv,
  telemetryEnv,
  type Env,
} from '@colophon/config';
import { z } from 'zod';

const seconds = (fallback: number) => z.coerce.number().positive().default(fallback);

export const fetchEnv = z.object({
  /** Fetch jobs one worker process runs at once (global concurrency cap). */
  FETCH_CONCURRENCY: z.coerce.number().int().min(1).max(500).default(50),
  /** Shown to site owners in our User-Agent. */
  FETCHER_CONTACT_URL: z.url().default('https://github.com/harshith121247/colophon-reader'),
  FETCH_MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(5 * 1024 * 1024),
  FETCH_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  // Politeness: an ordinary site allows a short burst, then one fetch every N seconds.
  POLITENESS_DOMAIN_BURST: z.coerce.number().int().min(1).default(3),
  POLITENESS_DOMAIN_SECONDS_PER_FETCH: seconds(5),
  // Shared hosts (Substack, Medium, …) serve many feeds; still bounded, a little faster.
  POLITENESS_SHARED_BURST: z.coerce.number().int().min(1).default(10),
  POLITENESS_SHARED_FETCHES_PER_SECOND: z.coerce.number().positive().default(2),
  POLITENESS_PER_SITE_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  /** Must match the scheduler's lease, so deferred jobs keep their claim. */
  SCHEDULER_LEASE_SECONDS: z.coerce.number().int().min(60).default(1800),
  RAW_PAYLOAD_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  /** Articles nobody starred, saved or tagged go after this long. */
  ARTICLE_RETENTION_DAYS: z.coerce.number().int().min(30).default(180),
  FETCH_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  /** What readers did. The reading numbers look back 90 days, so never less. */
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(91).default(400),
  /** Parse jobs run at once per worker process (CPU-bound). */
  PROCESS_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
});

/** Phase 5: sanitizing, full-text extraction, and reprocessing. */
export const contentEnv = z.object({
  /** Sanitize jobs at once per worker process (CPU-bound). */
  CONTENT_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  /** Article fetches at once per worker process (network-bound; politeness still applies). */
  EXTRACT_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
  /** How long an unwrapped short link is remembered. */
  DECLOAK_CACHE_DAYS: z.coerce.number().int().min(1).default(30),
  /** Entries per reprocess job, and the most entries one sweep queues. */
  REPROCESS_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(200),
  REPROCESS_MAX_PER_SWEEP: z.coerce.number().int().min(1).default(20_000),
  /** Websites visited for their icon each minute. */
  SITE_ICONS_PER_SWEEP: z.coerce.number().int().min(1).max(1000).default(40),
  /** Fetch the catalog's websites before anyone follows them. Off in tests of the full stack. */
  KEEP_CATALOG_READY: z.stringbool().default(true),
});

/** Looking after itself: health checks and the emails about them (ADR 0018). */
export const healthEnv = z.object({
  /** Who hears when something is wrong. Without it (or SMTP_URL) nothing is sent. */
  ALERT_EMAIL: z.email().optional(),
  SMTP_URL: mailEnv.shape.SMTP_URL.optional(),
  MAIL_FROM: mailEnv.shape.MAIL_FROM,
  APP_ORIGIN: authEnv.shape.APP_ORIGIN,
  BACKUP_STATUS_FILE: z.string().min(1).optional(),
  QUOTA_MAX_SUBSCRIPTIONS: limitsEnv.shape.QUOTA_MAX_SUBSCRIPTIONS,
});

export const workerEnvSchema = baseEnv
  .extend(redisEnv.shape)
  .extend(databaseEnv.shape)
  .extend(objectStorageEnv.shape)
  .extend(opsEnv(9101).shape)
  .extend(telemetryEnv.shape)
  .extend(fetchEnv.shape)
  .extend(imageProxyEnv.shape)
  .extend(contentEnv.shape)
  .extend(healthEnv.shape);

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(env?: Env) {
  return loadConfig(workerEnvSchema, env);
}

/** Politeness settings in the shape the fetch processor uses. */
export function politenessFrom(config: WorkerConfig) {
  return {
    domain: {
      capacity: config.POLITENESS_DOMAIN_BURST,
      refillPerSecond: 1 / config.POLITENESS_DOMAIN_SECONDS_PER_FETCH,
    },
    sharedHost: {
      capacity: config.POLITENESS_SHARED_BURST,
      refillPerSecond: config.POLITENESS_SHARED_FETCHES_PER_SECOND,
    },
    perSiteConcurrency: config.POLITENESS_PER_SITE_CONCURRENCY,
    // Longer than the fetcher's total timeout, so a live fetch never loses its slot.
    holdMs: config.FETCH_TOTAL_TIMEOUT_MS * 2,
    busyRetryMs: 2_000,
  };
}
