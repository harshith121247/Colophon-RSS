// `pnpm content:reprocess [--feed <id>] [--all]`: queue re-sanitizing now instead of waiting
// for the next maintenance sweep. Uses the worker's own configuration (.env).
import { parseArgs } from 'node:util';
import { JOBS, QUEUES, createIdGenerator, systemClock, systemRandom } from '@colophon/contracts';
import { createDatabase } from '@colophon/db';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { loadWorkerConfig } from '../config';
import { queueReprocessing } from '../processors/reprocess';

const { values } = parseArgs({
  options: {
    feed: { type: 'string' },
    all: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log(`Usage: pnpm content:reprocess [--feed <id>] [--all]

Queues every entry sanitized by an older sanitizer version (and every full text made by an
older extractor) for processing now. --feed limits it to one feed; --all re-sanitizes every
entry, even ones already at the current version.`);
  process.exit(0);
}
const feedId = values.feed === undefined ? undefined : Number(values.feed);
if (feedId !== undefined && (!Number.isInteger(feedId) || feedId <= 0)) {
  console.error('--feed must be a feed id (a positive number)');
  process.exit(1);
}

const config = loadWorkerConfig();
const database = createDatabase(config.DATABASE_URL, { max: 2 });
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const content = new Queue(QUEUES.content, { connection });
const extract = new Queue(QUEUES.extract, { connection });
const opts = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
  priority: 10,
} as const;

try {
  const result = await queueReprocessing(
    { db: database.db, clock: systemClock, ids: createIdGenerator(systemClock, systemRandom) },
    {
      content: async (jobs) => {
        await content.addBulk(
          jobs.map((j) => ({
            name: JOBS.content.sanitize,
            data: j.data,
            opts: { ...opts, jobId: j.id },
          })),
        );
      },
      extract: async (jobs) => {
        await extract.addBulk(
          jobs.map((j) => ({
            name: JOBS.extract.article,
            data: j.data,
            opts: { ...opts, jobId: j.id },
          })),
        );
      },
    },
    {
      batchSize: config.REPROCESS_BATCH_SIZE,
      maxEntries: Number.MAX_SAFE_INTEGER,
      all: values.all,
      ...(feedId === undefined ? {} : { feedId }),
    },
  );
  console.log(
    `Queued ${String(result.contentEntries)} entries in ${String(result.contentJobs)} content jobs, ` +
      `and ${String(result.extractJobs)} full-text redos. The worker processes them in the background.`,
  );
} finally {
  await Promise.all([content.close(), extract.close()]);
  connection.disconnect();
  await database.close();
}
