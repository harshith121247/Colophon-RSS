// Composition root for the worker process.
import { S3Client } from '@aws-sdk/client-s3';
import { SANITIZER_VERSION, createImageSigner } from '@colophon/content';
import {
  JOBS,
  LIVE_CHANNEL,
  QUEUES,
  createIdGenerator,
  systemClock,
  systemRandom,
  type LiveNotice,
  HEALTH_REPORT_KEY,
} from '@colophon/contracts';
import { sanitizeBacklog } from '@colophon/core';
import { createDatabase } from '@colophon/db';
import { buildUserAgent, createFetcher } from '@colophon/fetcher';
import { createFeedResolver } from '@colophon/feed-normalizer';
import {
  Counter,
  Gauge,
  Histogram,
  createLogger,
  createMetricsRegistry,
  startOpsServer,
  startTracing,
} from '@colophon/observability';
import { createConcurrencyLimiter, createTokenBuckets } from '@colophon/rate-limit';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { createTransport } from 'nodemailer';
import { loadWorkerConfig, politenessFrom } from './config';
import { createRedirectResolver } from './content/redirects';
import {
  contentProcessor,
  extractProcessor,
  fetchProcessor,
  processProcessor,
} from './processors/bullmq';
import { importProcessor } from './processors/import';
import { sendAlerts } from './health/alerts';
import { checkHealth } from './health/checks';
import { runMaintenanceJob } from './processors/maintenance';
import { processSystemJob } from './processors/system';
import {
  IMAGE_CACHE_PREFIX,
  SNAPSHOT_PREFIX,
  deleteObjectsOlderThan,
  ensureBucket,
  s3RawPayloadStore,
} from './storage/raw-payloads';

const config = loadWorkerConfig();
const tracing = startTracing({
  enabled: config.OTEL_ENABLED,
  serviceName: 'worker',
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});
const logger = createLogger({ service: 'worker', level: config.LOG_LEVEL });
const registry = createMetricsRegistry('worker');
const metrics = {
  fetches: new Counter({
    name: 'colophon_fetches_total',
    help: 'Feed fetches by result (ok, not_modified, error) and error class',
    labelNames: ['result', 'error_class'] as const,
    registers: [registry],
  }),
  duration: new Histogram({
    name: 'colophon_fetch_duration_seconds',
    help: 'Time to fetch a feed, redirects included',
    labelNames: ['result'] as const,
    buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  }),
  throttled: new Counter({
    name: 'colophon_fetch_throttled_total',
    help: 'Fetches deferred for per-site politeness (rate or busy) by host tier',
    labelNames: ['reason', 'tier'] as const,
    registers: [registry],
  }),
};
const processMetrics = {
  parses: new Counter({
    name: 'colophon_parses_total',
    help: 'Parsed documents by result (ok, error, missing_payload) and format or error reason',
    labelNames: ['result', 'detail'] as const,
    registers: [registry],
  }),
  entries: new Counter({
    name: 'colophon_entries_ingested_total',
    help: 'Entries by outcome: created, updated, unchanged, rematched (re-GUID)',
    labelNames: ['kind'] as const,
    registers: [registry],
  }),
  reGuid: new Counter({
    name: 'colophon_reguid_detected_total',
    help: 'Documents where most entries looked new and the re-GUID guard engaged',
    registers: [registry],
  }),
  duration: new Histogram({
    name: 'colophon_parse_duration_seconds',
    help: 'Time to load, parse, and ingest one document',
    labelNames: ['result'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  }),
};
const deadLetters = new Gauge({
  name: 'colophon_fetch_dead_letter_jobs',
  help: 'Fetch jobs that failed every retry (the dead-letter queue)',
  registers: [registry],
});
const contentMetrics = {
  entries: new Counter({
    name: 'colophon_content_entries_total',
    help: 'Entries handled by the content job: saved, stale (changed meanwhile), current (already done)',
    labelNames: ['result'] as const,
    registers: [registry],
  }),
  removed: new Counter({
    name: 'colophon_content_removed_total',
    help: 'What the sanitizer removed or changed, by kind (trackersRemoved, linksDecloaked, …)',
    labelNames: ['kind'] as const,
    registers: [registry],
  }),
  duration: new Histogram({
    name: 'colophon_sanitize_duration_seconds',
    help: 'Time to sanitize one entry (summary, content, earlier full text)',
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [registry],
  }),
};
const siteIconChecks = new Counter({
  name: 'colophon_site_icon_checks_total',
  help: 'Websites visited for their icon, by result (found, none, unreachable, deferred)',
  labelNames: ['result'] as const,
  registers: [registry],
});
const extractMetrics = {
  extractions: new Counter({
    name: 'colophon_extractions_total',
    help: 'Full-text attempts by result (ok, empty, paywalled, failed, skipped)',
    labelNames: ['result'] as const,
    registers: [registry],
  }),
  duration: new Histogram({
    name: 'colophon_extraction_duration_seconds',
    help: 'Time to fetch (or load) and extract one article',
    labelNames: ['result'] as const,
    buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  }),
};
const decloaks = new Counter({
  name: 'colophon_decloak_lookups_total',
  help: 'Short-link lookups by result (cached, resolved, unresolved, throttled)',
  labelNames: ['result'] as const,
  registers: [registry],
});
const contentDeadLetters = new Gauge({
  name: 'colophon_content_dead_letter_jobs',
  help: 'Content and extraction jobs that failed every retry, by queue',
  labelNames: ['queue'] as const,
  registers: [registry],
});
const sanitizeBacklogGauge = new Gauge({
  name: 'colophon_sanitize_backlog',
  help: 'Entries not yet sanitized by the current sanitizer version',
  registers: [registry],
});
const processDeadLetters = new Gauge({
  name: 'colophon_process_dead_letter_jobs',
  help: 'Parse jobs that failed every retry (the dead-letter queue)',
  registers: [registry],
});

const database = createDatabase(config.DATABASE_URL, {
  max: Math.min(
    config.FETCH_CONCURRENCY + config.CONTENT_CONCURRENCY + config.EXTRACT_CONCURRENCY + 5,
    80,
  ),
});
const core = {
  db: database.db,
  clock: systemClock,
  ids: createIdGenerator(systemClock, systemRandom),
  // Imports follow feeds here, and count against the same limit as following one by one.
  limits: { maxSubscriptions: config.QUOTA_MAX_SUBSCRIPTIONS },
};
// BullMQ requires maxRetriesPerRequest: null for blocking connections.
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const s3 = new S3Client({
  endpoint: config.S3_ENDPOINT,
  region: config.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  },
});
await ensureBucket(s3, config.S3_BUCKET);
const store = s3RawPayloadStore(s3, config.S3_BUCKET);
const snapshots = s3RawPayloadStore(s3, config.S3_BUCKET, SNAPSHOT_PREFIX);
const signImage = createImageSigner(config.IMAGE_PROXY_KEYS);

const fetchDeps = {
  core,
  logger,
  store,
  metrics,
  random: systemRandom,
  leaseSeconds: config.SCHEDULER_LEASE_SECONDS,
  politeness: politenessFrom(config),
  fetcher: createFetcher({
    clock: systemClock,
    userAgent: buildUserAgent('1.0', config.FETCHER_CONTACT_URL),
    limits: {
      maxBodyBytes: config.FETCH_MAX_BODY_BYTES,
      totalTimeoutMs: config.FETCH_TOTAL_TIMEOUT_MS,
    },
  }),
  buckets: createTokenBuckets({ redis: connection, clock: systemClock }),
  concurrency: createConcurrencyLimiter({ redis: connection, clock: systemClock }),
};
const resolveRedirect = createRedirectResolver({
  fetcher: fetchDeps.fetcher,
  redis: connection,
  buckets: fetchDeps.buckets,
  politeness: fetchDeps.politeness,
  cacheSeconds: config.DECLOAK_CACHE_DAYS * 86_400,
  metrics: decloaks,
});
// Live updates for readers (ADR 0011). Publishing is an ordinary command on this connection.
const announce = async (notice: LiveNotice) => {
  await connection.publish(LIVE_CHANNEL, JSON.stringify(notice));
};
const contentQueue = new Queue(QUEUES.content, { connection });
const extractQueue = new Queue(QUEUES.extract, { connection });
// Same retry and retention policy as the scheduler's jobs.
const JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 3600, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;
const reprocessQueues = {
  content: async (jobs: { id: string; data: unknown }[]) => {
    await contentQueue.addBulk(
      jobs.map((j) => ({
        name: JOBS.content.sanitize,
        data: j.data,
        opts: { ...JOB_OPTIONS, jobId: j.id, priority: 10 },
      })),
    );
  },
  extract: async (jobs: { id: string; data: unknown }[]) => {
    await extractQueue.addBulk(
      jobs.map((j) => ({
        name: JOBS.extract.article,
        data: j.data,
        opts: { ...JOB_OPTIONS, jobId: j.id, priority: 10 },
      })),
    );
  },
};

const mailer = config.SMTP_URL ? createTransport(config.SMTP_URL) : null;
const watched = Object.values(QUEUES).map((name) => new Queue(name, { connection }));

/** Checks the server, leaves the report for the admin page, and emails about trouble. */
async function lookAfterServer(): Promise<number> {
  const report = await checkHealth({
    core,
    redis: connection,
    backupStatusFile: config.BACKUP_STATUS_FILE,
    failedJobs: async (since) => {
      const recent = await Promise.all(watched.map((q) => q.getFailed(0, 200)));
      return recent.flat().filter((job) => (job.finishedOn ?? 0) >= since).length;
    },
  });
  await connection.set(HEALTH_REPORT_KEY, JSON.stringify(report));
  return sendAlerts(report, {
    redis: connection,
    origin: config.APP_ORIGIN,
    send: async ({ subject, text }) => {
      if (!mailer || !config.ALERT_EMAIL) return;
      await mailer.sendMail({ from: config.MAIL_FROM, to: config.ALERT_EMAIL, subject, text });
    },
  });
}

const workers = [
  new Worker(QUEUES.system, processSystemJob, { connection }),
  new Worker(QUEUES.fetch, fetchProcessor(fetchDeps), {
    connection,
    concurrency: config.FETCH_CONCURRENCY,
  }),
  // Parsing is CPU-bound; a few at a time keeps fetch workers responsive.
  new Worker(
    QUEUES.process,
    processProcessor({
      core,
      store,
      logger,
      metrics: processMetrics,
      articleDays: config.ARTICLE_RETENTION_DAYS,
    }),
    {
      connection,
      concurrency: config.PROCESS_CONCURRENCY,
    },
  ),
  new Worker(
    QUEUES.content,
    contentProcessor({
      core,
      logger,
      signImage,
      resolveRedirect,
      metrics: contentMetrics,
      announce,
    }),
    { connection, concurrency: config.CONTENT_CONCURRENCY },
  ),
  new Worker(
    QUEUES.extract,
    extractProcessor({
      core,
      logger,
      signImage,
      resolveRedirect,
      snapshots,
      random: systemRandom,
      fetcher: fetchDeps.fetcher,
      buckets: fetchDeps.buckets,
      concurrency: fetchDeps.concurrency,
      politeness: fetchDeps.politeness,
      metrics: extractMetrics,
    }),
    { connection, concurrency: config.EXTRACT_CONCURRENCY },
  ),
  // One import at a time per worker: each follows feeds one by one and is rarely urgent.
  new Worker(
    QUEUES.import,
    importProcessor({
      core,
      logger,
      announce,
      resolver: createFeedResolver({ fetcher: fetchDeps.fetcher, clock: systemClock }),
    }),
    { connection },
  ),
  new Worker(
    QUEUES.maintenance,
    (job) =>
      runMaintenanceJob(job.name, {
        core,
        store,
        snapshots,
        logger,
        rawRetentionDays: config.RAW_PAYLOAD_RETENTION_DAYS,
        pruneImages: {
          cacheDays: config.IMAGE_CACHE_DAYS,
          deleteOlderThan: (cutoff) =>
            deleteObjectsOlderThan(s3, config.S3_BUCKET, IMAGE_CACHE_PREFIX, cutoff),
        },
        retention: {
          articleDays: config.ARTICLE_RETENTION_DAYS,
          fetchLogDays: config.FETCH_LOG_RETENTION_DAYS,
          eventDays: config.EVENT_RETENTION_DAYS,
        },
        checkHealth: lookAfterServer,
        reprocess: {
          queues: reprocessQueues,
          options: {
            batchSize: config.REPROCESS_BATCH_SIZE,
            maxEntries: config.REPROCESS_MAX_PER_SWEEP,
          },
        },
        siteIcons: {
          fetcher: fetchDeps.fetcher,
          buckets: fetchDeps.buckets,
          concurrency: fetchDeps.concurrency,
          politeness: fetchDeps.politeness,
          maxSites: config.SITE_ICONS_PER_SWEEP,
          parallel: 4,
          checks: siteIconChecks,
        },
      }),
    { connection },
  ),
];
for (const worker of workers) {
  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, queue: worker.name, err }, 'job failed');
  });
}

// Upkeep runs on fixed schedules. Upserting is idempotent, so every worker can do it.
const maintenance = new Queue(QUEUES.maintenance, { connection });
await maintenance.upsertJobScheduler(
  'refresh-audience',
  { every: 15 * 60_000 },
  { name: JOBS.maintenance.refreshAudience },
);
await maintenance.upsertJobScheduler(
  'reprocess-content',
  { every: 10 * 60_000 },
  { name: JOBS.maintenance.reprocessContent },
);
if (config.KEEP_CATALOG_READY) {
  await maintenance.upsertJobScheduler(
    'keep-catalog-ready',
    { every: 15 * 60_000 },
    { name: JOBS.maintenance.keepCatalogReady },
  );
} else {
  await maintenance.removeJobScheduler('keep-catalog-ready');
}
await maintenance.upsertJobScheduler(
  'find-site-icons',
  { every: 60_000 },
  { name: JOBS.maintenance.findSiteIcons },
);
await maintenance.upsertJobScheduler(
  'merge-duplicate-feeds',
  { pattern: '41 3 * * *', tz: 'UTC' },
  { name: JOBS.maintenance.mergeDuplicateFeeds },
);
await maintenance.upsertJobScheduler(
  'roll-up-reading',
  { pattern: '7 2 * * *', tz: 'UTC' },
  { name: JOBS.maintenance.rollUpReading },
);
await maintenance.upsertJobScheduler(
  'schedule-old-saved',
  { pattern: '23 * * * *', tz: 'UTC' },
  { name: JOBS.maintenance.scheduleOldSaved },
);
await maintenance.upsertJobScheduler(
  'clean-up',
  { pattern: '29 1 * * *', tz: 'UTC' },
  { name: JOBS.maintenance.cleanUp },
);
await maintenance.upsertJobScheduler(
  'check-health',
  { every: 5 * 60_000 },
  { name: JOBS.maintenance.checkHealth },
);
await maintenance.upsertJobScheduler(
  'prune-raw-payloads',
  { pattern: '17 3 * * *', tz: 'UTC' },
  { name: JOBS.maintenance.pruneRawPayloads },
);

const fetchQueue = new Queue(QUEUES.fetch, { connection });
const processQueue = new Queue(QUEUES.process, { connection });
const dlqTimer = setInterval(() => {
  Promise.all([
    fetchQueue.getFailedCount(),
    processQueue.getFailedCount(),
    contentQueue.getFailedCount(),
    extractQueue.getFailedCount(),
    sanitizeBacklog(core, SANITIZER_VERSION),
  ]).then(
    ([fetchFailed, processFailed, contentFailed, extractFailed, backlog]) => {
      deadLetters.set(fetchFailed);
      processDeadLetters.set(processFailed);
      contentDeadLetters.set({ queue: QUEUES.content }, contentFailed);
      contentDeadLetters.set({ queue: QUEUES.extract }, extractFailed);
      sanitizeBacklogGauge.set(backlog);
    },
    (err: unknown) => {
      logger.warn({ err }, 'could not read dead-letter count');
    },
  );
}, 60_000);

const ops = await startOpsServer({
  port: config.OPS_PORT,
  registry,
  logger,
  isReady: () => workers.every((w) => w.isRunning()),
});
logger.info(
  {
    queues: Object.values(QUEUES),
    fetchConcurrency: config.FETCH_CONCURRENCY,
    processConcurrency: config.PROCESS_CONCURRENCY,
    contentConcurrency: config.CONTENT_CONCURRENCY,
    extractConcurrency: config.EXTRACT_CONCURRENCY,
  },
  'worker started',
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  clearInterval(dlqTimer);
  await Promise.all(workers.map((w) => w.close()));
  await Promise.all([
    maintenance.close(),
    fetchQueue.close(),
    processQueue.close(),
    contentQueue.close(),
    extractQueue.close(),
  ]);
  connection.disconnect();
  await database.close();
  await ops.close();
  await tracing.shutdown();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
