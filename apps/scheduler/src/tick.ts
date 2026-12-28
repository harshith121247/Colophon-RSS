import {
  fetchJobId,
  outboxJobId,
  processJobSchema,
  type FetchJob,
  type ProcessJob,
} from '@colophon/contracts';
import {
  FEED_FETCHED_TOPIC,
  claimDueFeeds,
  outboxBacklog,
  relayOutbox,
  schedulerLagSeconds,
  type ClaimedFeed,
  type CoreContext,
  type OutboxMessage,
} from '@colophon/core';
import type { Counter, Gauge, Logger } from '@colophon/observability';

export interface FetchJobToEnqueue {
  id: string;
  data: FetchJob;
  /** BullMQ priority: lower runs first. */
  priority: number;
}

/** Hands claimed feeds to the worker queue (BullMQ in production, a fake in tests). */
export interface FetchEnqueuer {
  enqueue(jobs: FetchJobToEnqueue[]): Promise<void>;
}

export interface ProcessJobToEnqueue {
  id: string;
  data: ProcessJob;
}

/** Hands relayed outbox rows to the process queue. */
export interface ProcessEnqueuer {
  enqueue(jobs: ProcessJobToEnqueue[]): Promise<void>;
}

/** A job relayed from an outbox row, with a deterministic id (`outbox-{rowId}`). */
export interface RelayedJob {
  id: string;
  data: unknown;
}

/**
 * One outbox topic and where its rows go. Each tick relays every route's pending rows;
 * a row becomes at most one job however often the relay retries.
 */
export interface OutboxRoute {
  topic: string;
  /** Turns a row into a job, or null for a malformed row (logged and skipped). */
  toJob(message: OutboxMessage, logger: Logger): RelayedJob | null;
  enqueue(jobs: RelayedJob[]): Promise<void>;
}

/** The `feed.fetched` → process queue route, from a process enqueuer. */
export function processRoute(enqueuer: ProcessEnqueuer): OutboxRoute {
  return {
    topic: FEED_FETCHED_TOPIC,
    toJob: toProcessJob,
    enqueue: (jobs) => enqueuer.enqueue(jobs as ProcessJobToEnqueue[]),
  };
}

export interface SchedulerMetrics {
  claimed: Counter;
  lagSeconds: Gauge;
  relayed?: Counter;
  outboxBacklog?: Gauge<'topic'>;
}

export interface TickDeps {
  core: CoreContext;
  logger: Logger;
  enqueuer: FetchEnqueuer;
  batchSize: number;
  /** Upper bound on batches per tick, so one tick cannot run forever while catching up. */
  maxBatches: number;
  leaseSeconds: number;
  metrics?: SchedulerMetrics;
  /** When set, the tick also relays `feed.fetched` outbox rows to the process queue. */
  processEnqueuer?: ProcessEnqueuer;
  /** Further outbox topics to relay (content and extraction, Phase 5). */
  routes?: OutboxRoute[];
  relayBatchSize?: number;
}

export interface TickResult {
  /** When this tick ran (from the injected clock). */
  ranAt: Date;
  /** Feeds claimed and enqueued this tick. */
  claimed: number;
  /** Oldest overdue feed after this tick, in seconds. */
  lagSeconds: number;
  /** Outbox rows relayed to worker queues this tick. */
  relayed: number;
}

/** Turns a `feed.fetched` outbox row into a parse job; malformed rows are skipped. */
export function toProcessJob(message: OutboxMessage, logger: Logger): ProcessJobToEnqueue | null {
  const parsed = processJobSchema.safeParse({ ...message.payload, outboxId: message.id });
  if (!parsed.success) {
    logger.error(
      { outboxId: message.id, issues: parsed.error.issues.length },
      'malformed feed.fetched outbox row skipped',
    );
    return null;
  }
  return { id: outboxJobId(message.id), data: parsed.data };
}

const ACTIVE_READERS_MS = 24 * 60 * 60 * 1000;

/** Feeds whose readers were here in the last day jump the queue. */
export function priorityFor(claim: ClaimedFeed, nowMs: number): number {
  return claim.readersActiveAt && nowMs - claim.readersActiveAt.getTime() < ACTIVE_READERS_MS
    ? 1
    : 5;
}

/**
 * One scheduler iteration: claim due feeds in batches and enqueue one fetch job each. If
 * enqueueing fails, the claimed feeds are simply picked up again when their lease ends.
 */
export async function runSchedulerTick(deps: TickDeps): Promise<TickResult> {
  const { core, logger } = deps;
  const ranAt = core.clock.now();
  let claimed = 0;
  for (let batch = 0; batch < deps.maxBatches; batch++) {
    const claims = await claimDueFeeds(core, {
      limit: deps.batchSize,
      leaseSeconds: deps.leaseSeconds,
    });
    if (claims.length === 0) break;
    await deps.enqueuer.enqueue(
      claims.map((claim) => ({
        id: fetchJobId(claim.feedId, claim.claimToken),
        priority: priorityFor(claim, ranAt.getTime()),
        data: {
          feedId: claim.feedId,
          claimToken: claim.claimToken,
          fetchUrl: claim.fetchUrl,
          etag: claim.etag,
          lastModified: claim.lastModified,
          bodyHash: claim.bodyHash,
          subscriberCount: claim.subscriberCount,
        },
      })),
    );
    claimed += claims.length;
    if (claims.length < deps.batchSize) break;
  }
  let relayed = 0;
  const routes = [
    ...(deps.processEnqueuer ? [processRoute(deps.processEnqueuer)] : []),
    ...(deps.routes ?? []),
  ];
  const limit = deps.relayBatchSize ?? 500;
  for (const route of routes) {
    for (let batch = 0; batch < deps.maxBatches; batch++) {
      const n = await relayOutbox(core, { topics: [route.topic], limit }, async (messages) => {
        const jobs = messages.flatMap((m) => route.toJob(m, logger) ?? []);
        if (jobs.length) await route.enqueue(jobs);
      });
      relayed += n;
      if (n < limit) break;
    }
  }
  if (routes.length > 0) {
    const backlog = await outboxBacklog(core);
    for (const [topic, count] of Object.entries(backlog))
      deps.metrics?.outboxBacklog?.set({ topic }, count);
  }

  const lagSeconds = await schedulerLagSeconds(core);
  deps.metrics?.claimed.inc(claimed);
  deps.metrics?.relayed?.inc(relayed);
  deps.metrics?.lagSeconds.set(lagSeconds);
  if (claimed > 0 || relayed > 0) logger.debug({ claimed, relayed, lagSeconds }, 'scheduler tick');
  return { ranAt, claimed, lagSeconds, relayed };
}
