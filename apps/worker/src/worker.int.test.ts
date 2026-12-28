import { describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { processSystemJob } from './processors/system';
import { JOBS, QUEUES } from './queues';

describeIntegration('system queue round-trip', () => {
  let redis: TestRedis | undefined;
  let connection: Redis | undefined;
  let queue: Queue | undefined;
  let events: QueueEvents | undefined;
  let worker: Worker | undefined;

  beforeAll(async () => {
    redis = await startTestRedis();
    connection = new Redis(redis.url, { maxRetriesPerRequest: null });
    // A unique prefix keeps parallel test runs from sharing queues.
    const prefix = redis.prefix.slice(0, -1);
    queue = new Queue(QUEUES.system, { connection, prefix });
    events = new QueueEvents(QUEUES.system, { connection: connection.duplicate(), prefix });
    worker = new Worker(QUEUES.system, processSystemJob, { connection, prefix });
    await events.waitUntilReady();
  }, 120_000);

  afterAll(async () => {
    // Optional chaining: if setup failed, report that error instead of a cleanup crash.
    await worker?.close();
    await events?.close();
    await queue?.obliterate({ force: true });
    await queue?.close();
    connection?.disconnect();
    await redis?.stop();
  });

  it('processes a noop job end to end', async () => {
    const job = await queue!.add(JOBS.system.noop, {});
    const result: unknown = await job.waitUntilFinished(events!, 10_000);
    expect(result).toEqual({ ok: true, job: 'noop' });
  });
});
