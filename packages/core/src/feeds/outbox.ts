import { feeds, outbox } from '@colophon/db';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';

export interface OutboxMessage {
  id: number;
  topic: string;
  payload: Record<string, unknown>;
}

/**
 * Relays pending outbox rows to a queue (CLAUDE.md §5: post-processing is triggered from
 * the outbox, never fire-and-forget). Rows are claimed with SKIP LOCKED and marked
 * processed in the same transaction that hands them to `deliver`; if the transaction then
 * fails, the row is relayed again, and the deterministic job id makes that harmless.
 */
export async function relayOutbox(
  ctx: CoreContext,
  options: { topics: string[]; limit: number },
  deliver: (messages: OutboxMessage[]) => Promise<void>,
): Promise<number> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: outbox.id, topic: outbox.topic, payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          isNull(outbox.processedAt),
          lte(outbox.availableAt, now),
          inArray(outbox.topic, options.topics),
        ),
      )
      .orderBy(asc(outbox.id))
      .limit(options.limit)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    await deliver(rows);
    await tx
      .update(outbox)
      .set({ processedAt: now, attempts: sql`${outbox.attempts} + 1` })
      .where(
        inArray(
          outbox.id,
          rows.map((r) => r.id),
        ),
      );
    return rows.length;
  });
}

/** Rows still waiting, per topic: the backlog metric. */
export async function outboxBacklog(ctx: CoreContext): Promise<Record<string, number>> {
  const rows = await ctx.db
    .select({ topic: outbox.topic, n: sql<number>`count(*)::int` })
    .from(outbox)
    .where(isNull(outbox.processedAt))
    .groupBy(outbox.topic);
  return Object.fromEntries(rows.map((r) => [r.topic, r.n]));
}

/**
 * Notes that a feed downloads but cannot be read. Health stays with the fetch outcome
 * (ADR 0008); the error class makes the problem visible to subscribers and operators.
 */
export async function recordParseFailure(ctx: CoreContext, feedId: number): Promise<void> {
  await ctx.db
    .update(feeds)
    .set({ lastErrorClass: 'parse', updatedAt: ctx.clock.now() })
    .where(eq(feeds.id, feedId));
}
