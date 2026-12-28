import { assertWithinQuota } from '@colophon/contracts';
import { feeds, subscriptions, users, type Transaction } from '@colophon/db';
import { and, asc, count, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { recordEvents } from '../events';
import { backfillWatermark } from './backfill';
import { getOwnedFolder } from './folders';

/** Loads a subscription owned by `userId`, or throws not_found (also for other users'). */
export async function getOwnedSubscription(
  tx: Transaction | CoreContext['db'],
  userId: string,
  subscriptionId: string,
) {
  const sub = await tx.query.subscriptions.findFirst({
    where: and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)),
  });
  if (!sub) throw new DomainError('not_found', 'Subscription not found.');
  return sub;
}

export interface SubscribeInput {
  feedId: number;
  folderId?: string | null;
  customTitle?: string | null;
}

/** How many feeds this reader may follow: their own limit, else the usual one. */
export async function subscriptionLimit(
  ctx: Pick<CoreContext, 'db' | 'limits'>,
  userId: string,
): Promise<number | undefined> {
  const user = await ctx.db.query.users.findFirst({
    columns: { maxSubscriptions: true },
    where: eq(users.id, userId),
  });
  return ctx.limits?.maxSubscriptions === undefined
    ? undefined
    : (user?.maxSubscriptions ?? ctx.limits.maxSubscriptions);
}

/**
 * Locks the user's row while counting, so two simultaneous subscribes cannot both pass the
 * check and overshoot the limit.
 */
async function assertSubscriptionQuota(tx: Transaction, userId: string, usual?: number) {
  if (usual === undefined) return;
  const [owner] = await tx
    .select({ own: users.maxSubscriptions })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  if (!owner) throw new DomainError('not_found', 'Account not found.');
  const limit = owner.own ?? usual;
  const [row] = await tx
    .select({ n: count() })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId));
  assertWithinQuota(
    'subscriptions',
    row?.n ?? 0,
    limit,
    `You can follow up to ${String(limit)} feeds. Unsubscribe from some to add more.`,
  );
}

/**
 * Subscribes a user to a feed. Only the feed's newest few entries start unread
 * (BACKFILL_UNREAD); a feed with no entries yet gets that start when they arrive.
 */
export async function subscribe(ctx: CoreContext, userId: string, input: SubscribeInput) {
  try {
    return await ctx.db.transaction(async (tx) => {
      const folderId = input.folderId ?? null;
      if (folderId) await getOwnedFolder(tx, userId, folderId);
      await assertSubscriptionQuota(tx, userId, ctx.limits?.maxSubscriptions);
      const feed = await tx.query.feeds.findFirst({ where: eq(feeds.id, input.feedId) });
      if (!feed) throw new DomainError('not_found', 'Feed not found.');

      const now = ctx.clock.now();
      const [sub] = await tx
        .insert(subscriptions)
        .values({
          id: ctx.ids.uuidv7(),
          userId,
          feedId: input.feedId,
          folderId,
          customTitle: input.customTitle ?? null,
          readWatermarkEntryId: await backfillWatermark(tx, input.feedId),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!sub) throw new Error('subscribe: insert returned nothing');
      // A feed nobody followed is only looked at once a day; now someone is waiting.
      await tx
        .update(feeds)
        .set({ nextFetchAt: sql`least(${feeds.nextFetchAt}, ${now})` })
        .where(
          and(
            eq(feeds.id, feed.id),
            eq(feeds.subscriberCount, 0),
            or(isNull(feeds.claimedUntil), lte(feeds.claimedUntil, now)),
            or(
              isNull(feeds.lastFetchedAt),
              lte(feeds.lastFetchedAt, new Date(now.getTime() - 15 * 60_000)),
            ),
          ),
        );
      await recordEvents(tx, ctx, userId, [
        {
          type: 'subscription.created',
          payload: {
            subscriptionId: sub.id,
            feedId: sub.feedId,
            folderId: sub.folderId,
            customTitle: sub.customTitle,
          },
        },
      ]);
      return sub;
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DomainError('conflict', 'You are already subscribed to this feed.');
    throw err;
  }
}

/** Unsubscribes. Starred and saved entries from that feed are kept. */
export async function unsubscribe(ctx: CoreContext, userId: string, subscriptionId: string) {
  await ctx.db.transaction(async (tx) => {
    const sub = await getOwnedSubscription(tx, userId, subscriptionId);
    await tx.delete(subscriptions).where(eq(subscriptions.id, sub.id));
    await recordEvents(tx, ctx, userId, [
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
    ]);
  });
}

/** Moves a subscription into a folder, or to the root with `null`. */
export async function moveSubscription(
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
  folderId: string | null,
) {
  return ctx.db.transaction(async (tx) => {
    const sub = await getOwnedSubscription(tx, userId, subscriptionId);
    if (folderId) await getOwnedFolder(tx, userId, folderId);
    if (sub.folderId === folderId) return sub;
    const [updated] = await tx
      .update(subscriptions)
      .set({ folderId, updatedAt: ctx.clock.now() })
      .where(eq(subscriptions.id, sub.id))
      .returning();
    if (!updated) throw new Error('moveSubscription: update returned nothing');
    await recordEvents(tx, ctx, userId, [
      {
        type: 'subscription.moved',
        payload: { subscriptionId: sub.id, fromFolderId: sub.folderId, toFolderId: folderId },
      },
    ]);
    return updated;
  });
}

/** A user's subscriptions, oldest first. */
export async function listSubscriptions(db: CoreContext['db'], userId: string) {
  return db.query.subscriptions.findMany({
    where: eq(subscriptions.userId, userId),
    orderBy: [asc(subscriptions.createdAt), asc(subscriptions.id)],
  });
}

/** Gives a subscription its own name, or back the feed's (`null`). */
export async function renameSubscription(
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
  title: string | null,
) {
  const next = title?.trim() ? title.trim().slice(0, 200) : null;
  return ctx.db.transaction(async (tx) => {
    const sub = await getOwnedSubscription(tx, userId, subscriptionId);
    if (sub.customTitle === next) return sub;
    const [updated] = await tx
      .update(subscriptions)
      .set({ customTitle: next, updatedAt: ctx.clock.now() })
      .where(eq(subscriptions.id, sub.id))
      .returning();
    if (!updated) throw new Error('renameSubscription: update returned nothing');
    await recordEvents(tx, ctx, userId, [
      {
        type: 'subscription.renamed',
        payload: { subscriptionId: sub.id, from: sub.customTitle, to: next },
      },
    ]);
    return updated;
  });
}

/** What the reader shows for a subscription: its own fields plus the feed's name and health. */
export interface SubscriptionView {
  id: string;
  feedId: number;
  folderId: string | null;
  /** The name to show: the subscriber's own, else the feed's, else its address. */
  title: string;
  customTitle: string | null;
  feedTitle: string | null;
  feedUrl: string;
  siteUrl: string | null;
  /** Where the website's icon is; the API signs it for our image proxy. */
  iconUrl: string | null;
  health: 'active' | 'degraded' | 'dead';
  lastErrorClass: string | null;
  lastSuccessAt: Date | null;
  createdAt: Date;
}

function subscriptionViews(db: CoreContext['db'], userId: string) {
  return db
    .select({
      id: subscriptions.id,
      feedId: subscriptions.feedId,
      folderId: subscriptions.folderId,
      customTitle: subscriptions.customTitle,
      feedTitle: feeds.title,
      feedUrl: feeds.url,
      siteUrl: feeds.siteUrl,
      iconUrl: sql<string | null>`coalesce(${feeds.siteIconUrl}, ${feeds.iconUrl})`,
      health: feeds.healthState,
      lastErrorClass: feeds.lastErrorClass,
      lastSuccessAt: feeds.lastSuccessAt,
      createdAt: subscriptions.createdAt,
    })
    .from(subscriptions)
    .innerJoin(feeds, eq(feeds.id, subscriptions.feedId))
    .where(eq(subscriptions.userId, userId))
    .$dynamic();
}

function toView(row: Omit<SubscriptionView, 'title'>): SubscriptionView {
  return { ...row, title: row.customTitle ?? row.feedTitle ?? row.feedUrl };
}

/** Every subscription with its feed's details, in the order they were added. */
export async function listSubscriptionViews(
  db: CoreContext['db'],
  userId: string,
): Promise<SubscriptionView[]> {
  const rows = await subscriptionViews(db, userId).orderBy(
    asc(subscriptions.createdAt),
    asc(subscriptions.id),
  );
  return rows.map(toView);
}

/** One subscription with its feed's details, or not_found (also for other users'). */
export async function getSubscriptionView(
  db: CoreContext['db'],
  userId: string,
  subscriptionId: string,
): Promise<SubscriptionView> {
  const [row] = await subscriptionViews(db, userId)
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.id, subscriptionId)))
    .limit(1);
  if (!row) throw new DomainError('not_found', 'Subscription not found.');
  return toView(row);
}

/** Ids of the feeds a reader follows (live updates use it to filter new-entry notices). */
export async function followedFeedIds(db: CoreContext['db'], userId: string): Promise<number[]> {
  const rows = await db
    .select({ feedId: subscriptions.feedId })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId));
  return rows.map((r) => r.feedId);
}
