import { entries, feeds, subscriptions } from '@colophon/db';
import { and, desc, eq, ne, or, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';
import { recordEvents } from '../events';

type FeedRow = typeof feeds.$inferSelect;

/**
 * Returns the global feed for `url`, creating it if needed. Feeds are shared: one row per
 * URL for the whole platform. An address that a known feed was confirmed to redirect to,
 * and a merged duplicate, both resolve to the feed that is actually fetched.
 */
export async function findOrCreateFeed(ctx: CoreContext, url: string): Promise<FeedRow> {
  const known = await ctx.db.query.feeds.findFirst({
    where: or(eq(feeds.url, url), eq(feeds.canonicalUrl, url)),
    orderBy: [feeds.id],
  });
  if (known) return followMerges(ctx, known);
  const now = ctx.clock.now();
  const [created] = await ctx.db
    .insert(feeds)
    .values({ url, createdAt: now, updatedAt: now, nextFetchAt: now })
    .onConflictDoNothing({ target: feeds.url })
    .returning();
  if (created) return created;
  const existing = await ctx.db.query.feeds.findFirst({ where: eq(feeds.url, url) });
  if (!existing) throw new Error(`findOrCreateFeed: feed vanished for ${url}`);
  return followMerges(ctx, existing);
}

async function followMerges(ctx: CoreContext, feed: FeedRow): Promise<FeedRow> {
  let current = feed;
  for (let hop = 0; hop < 5 && current.mergedIntoFeedId !== null; hop++) {
    const target = await ctx.db.query.feeds.findFirst({
      where: eq(feeds.id, current.mergedIntoFeedId),
    });
    if (!target) break;
    current = target;
  }
  return current;
}

/**
 * Lets a subscriber ask for a broken feed to be tried again now: back to active, fetched on
 * the scheduler's next pass. A feed that is working needs no retry.
 */
export async function retryFeed(
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ feedId: subscriptions.feedId, health: feeds.healthState })
      .from(subscriptions)
      .innerJoin(feeds, eq(feeds.id, subscriptions.feedId))
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)));
    if (!row) throw new DomainError('not_found', 'Subscription not found.');
    if (row.health === 'active')
      throw new DomainError('invalid', 'This feed is working; there is nothing to retry.');
    const now = ctx.clock.now();
    await tx
      .update(feeds)
      .set({
        healthState: 'active',
        consecutiveFailures: 0,
        lastErrorClass: null,
        nextFetchAt: now,
        updatedAt: now,
      })
      .where(eq(feeds.id, row.feedId));
  });
}

export interface MergeResult {
  merged: number;
  subscriptionsMoved: number;
}

/**
 * Folds duplicate feeds together: feeds whose real address (after confirmed permanent
 * redirects) is the same. The oldest feed survives; the others' subscribers move to it,
 * starting from its newest entry (earlier read state can't carry over, since entries
 * differ); a user who already follows the survivor keeps that subscription. Duplicates stop
 * being fetched. Starred and saved entries of a duplicate stay visible. Recorded as system
 * events, which are not undoable.
 */
export async function mergeDuplicateFeeds(ctx: CoreContext, limit = 100): Promise<MergeResult> {
  const groups = await ctx.db.execute<{ survivor: string; duplicates: string[] }>(sql`
    select min(id) as survivor, (array_agg(id order by id))[2:] as duplicates
    from ${feeds}
    where merged_into_feed_id is null
    group by coalesce(canonical_url, url)
    having count(*) > 1
    limit ${limit}`);
  const result: MergeResult = { merged: 0, subscriptionsMoved: 0 };
  for (const group of groups.rows) {
    const survivorId = Number(group.survivor);
    for (const duplicate of group.duplicates.map(Number)) {
      result.subscriptionsMoved += await mergeFeed(ctx, duplicate, survivorId);
      result.merged++;
    }
  }
  return result;
}

async function mergeFeed(
  ctx: CoreContext,
  duplicateId: number,
  survivorId: number,
): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const [newest] = await tx
      .select({ id: entries.id })
      .from(entries)
      .where(eq(entries.feedId, survivorId))
      .orderBy(desc(entries.id))
      .limit(1);
    const watermark = newest?.id ?? 0;
    const subs = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.feedId, duplicateId))
      .for('update');
    let moved = 0;
    for (const sub of subs) {
      const already = await tx.query.subscriptions.findFirst({
        where: and(
          eq(subscriptions.userId, sub.userId),
          eq(subscriptions.feedId, survivorId),
          ne(subscriptions.id, sub.id),
        ),
      });
      if (already) {
        await tx.delete(subscriptions).where(eq(subscriptions.id, sub.id));
        await recordEvents(
          tx,
          ctx,
          sub.userId,
          [
            {
              type: 'subscription.deleted',
              payload: {
                subscriptionId: sub.id,
                feedId: sub.feedId,
                folderId: sub.folderId,
                customTitle: sub.customTitle,
                readWatermarkEntryId: sub.readWatermarkEntryId,
              },
            },
          ],
          'system',
        );
        continue;
      }
      await tx
        .update(subscriptions)
        .set({ feedId: survivorId, readWatermarkEntryId: watermark, updatedAt: now })
        .where(eq(subscriptions.id, sub.id));
      await recordEvents(
        tx,
        ctx,
        sub.userId,
        [
          {
            type: 'subscription.feed_changed',
            payload: {
              subscriptionId: sub.id,
              fromFeedId: duplicateId,
              toFeedId: survivorId,
              previousWatermark: sub.readWatermarkEntryId,
              watermark,
            },
          },
        ],
        'system',
      );
      moved++;
    }
    await tx
      .update(feeds)
      .set({ mergedIntoFeedId: survivorId, updatedAt: now })
      .where(eq(feeds.id, duplicateId));
    return moved;
  });
}
