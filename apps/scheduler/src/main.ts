// Composition root for the scheduler process.
import { JOBS, QUEUES, createIdGenerator, systemClock, systemRandom } from '@colophon/contracts';
import { createDatabase } from '@colophon/db';
import {
  Counter,
  Gauge,
  createLogger,
  createMetricsRegistry,
  startOpsServer,
  startTracing,
} from '@colophon/observability';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { loadSchedulerConfig } from './config';
import { bullmqEnqueuer, bullmqProcessEnqueuer, bullmqRelayEnqueuer } from './enqueuer';
import { contentRoute, extractRoute, importRoute } from './routes';
import { runSchedulerTick } from './tick';

const config = loadSchedulerConfig();
const tracing = startTracing({
  enabled: config.OTEL_ENABLED,
  serviceName: 'scheduler',
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});
const logger = createLogger({ service: 'scheduler', level: config.LOG_LEVEL });
const registry = createMetricsRegistry('scheduler');
const metrics = {
  claimed: new Counter({
    name: 'colophon_scheduler_claimed_total',
    help: 'Feeds claimed and enqueued for fetching',
    registers: [registry],
  }),
  lagSeconds: new Gauge({
    name: 'colophon_scheduler_lag_seconds',
    help: 'Seconds the oldest due feed is overdue (now − next_fetch_at)',
    registers: [registry],
  }),
  relayed: new Counter({
    name: 'colophon_outbox_relayed_total',
    help: 'Outbox rows handed to worker queues',
    registers: [registry],
  }),
  outboxBacklog: new Gauge({
    name: 'colophon_outbox_backlog',
    help: 'Outbox rows waiting to be relayed, by topic',
    labelNames: ['topic'] as const,
    registers: [registry],
  }),
};

const database = createDatabase(config.DATABASE_URL);
const core = {
  db: database.db,
  clock: systemClock,
  ids: createIdGenerator(systemClock, systemRandom),
};
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const fetchQueue = new Queue(QUEUES.fetch, { connection });
const processQueue = new Queue(QUEUES.process, { connection });
const contentQueue = new Queue(QUEUES.content, { connection });
const extractQueue = new Queue(QUEUES.extract, { connection });
const importQueue = new Queue(QUEUES.import, { connection });
const routes = [
  contentRoute(bullmqRelayEnqueuer(contentQueue, JOBS.content.sanitize)),
  extractRoute(bullmqRelayEnqueuer(extractQueue, JOBS.extract.article)),
  importRoute(bullmqRelayEnqueuer(importQueue, JOBS.import.opml)),
];
const enqueuer = bullmqEnqueuer(fetchQueue);
const processEnqueuer = bullmqProcessEnqueuer(processQueue);
const ops = await startOpsServer({ port: config.OPS_PORT, registry, logger });

// Ticks never overlap: the next one is scheduled only after the previous finishes.
let timer: NodeJS.Timeout | undefined;
let stopped = false;
async function loop(): Promise<void> {
  try {
    await runSchedulerTick({
      core,
      logger,
      enqueuer,
      processEnqueuer,
      routes,
      metrics,
      batchSize: config.SCHEDULER_BATCH_SIZE,
      maxBatches: config.SCHEDULER_MAX_BATCHES,
      leaseSeconds: config.SCHEDULER_LEASE_SECONDS,
    });
  } catch (err) {
    logger.error({ err }, 'scheduler tick failed');
  }
  if (!stopped) timer = setTimeout(() => void loop(), config.SCHEDULER_TICK_MS);
}
void loop();
logger.info({ tickMs: config.SCHEDULER_TICK_MS }, 'scheduler started');

async function shutdown(signal: string): Promise<void> {
  if (stopped) return;
  stopped = true;
  clearTimeout(timer);
  logger.info({ signal }, 'shutting down');
  await Promise.all([
    fetchQueue.close(),
    processQueue.close(),
    contentQueue.close(),
    extractQueue.close(),
    importQueue.close(),
  ]);
  connection.disconnect();
  await database.close();
  await ops.close();
  await tracing.shutdown();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
