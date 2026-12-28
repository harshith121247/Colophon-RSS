/**
 * Per-user entry state: read/unread, star, save, and mark-all-read. Every change writes
 * its events in the same transaction (hook 1). Unchanged entries produce no event, so
 * repeating an action is harmless.
 */
import { nextReturn, preferencesSchema, type ReturnPace } from '@colophon/contracts';
import { entries, entryUserState, subscriptions, users, type Transaction } from '@colophon/db';
import { and, eq, inArray, isNotNull, isNull, lte, max, or, sql } from 'drizzle-orm';
import { compileQuery, type Query } from '@colophon/query-lang';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';
import { recordEvents, type DomainEvent, type RecordedGroup, type ReturnState } from '../events';
import {
  isRead,
  overrideForMarkRead,
  overrideForMarkUnread,
  watermarkForMarkAllRead,
  type ReadOverride,
} from '../read-state';
import { getOwnedSubscription } from './subscriptions';

export interface ChangeResult {
  /** Entries whose state actually changed. */
  changed: number;
  /** The event group for undo, or null when nothing changed. */
  group: RecordedGroup | null;
}

interface EntryContext {
  entryId: number;
  /** Null when the reader doesn't follow the feed. */
  subscriptionId: string | null;
  watermark: number;
  readOverride: ReadOverride;
  starredAt: Date | null;
  savedAt: Date | null;
  returning: ReturnState;
}

/** The columns that say when a saved article comes back, for a select. */
const RETURNING = {
  backAt: entryUserState.resurfaceAt,
  timesBack: entryUserState.resurfaceCount,
  lastBackAt: entryUserState.lastResurfacedAt,
};

const returnState = (r: {
  backAt: Date | null;
  timesBack: number | null;
  lastBackAt: Date | null;
}): ReturnState => ({
  at: r.backAt?.toISOString() ?? null,
  times: r.timesBack ?? 0,
  lastAt: r.lastBackAt?.toISOString() ?? null,
});

type LoadedRow = Omit<EntryContext, 'returning'> & Parameters<typeof returnState>[0];
const complete = ({ backAt, timesBack, lastBackAt, ...row }: LoadedRow): EntryContext => ({
  ...row,
  returning: returnState({ backAt, timesBack, lastBackAt }),
});

/** A return state as the columns that hold it; undefined (old events) clears them. */
export const returnColumns = (r: ReturnState | undefined) => ({
  resurfaceAt: r?.at ? new Date(r.at) : null,
  resurfaceCount: r?.times ?? 0,
  lastResurfacedAt: r?.lastAt ? new Date(r.lastAt) : null,
});

/** How soon this reader wants saved articles back. */
async function paceOf(tx: Transaction, userId: string): Promise<ReturnPace> {
  const [user] = await tx
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId));
  return preferencesSchema.parse(user?.preferences ?? {}).returning;
}

/**
 * Loads the user's view of the given entries, locking their subscriptions. Besides the feeds
 * they follow, a reader may act on articles they starred or saved, and on those of `openFeeds`
 * (feeds shown to everybody, ADR 0016). Throws not_found if any other entry is among them, so
 * a bulk action is all-or-nothing.
 */
async function loadEntryContexts(
  tx: Transaction,
  userId: string,
  entryIds: number[],
  openFeeds: number[],
): Promise<EntryContext[]> {
  const unique = [...new Set(entryIds)];
  if (unique.length === 0) return [];
  const rows = await tx
    .select({
      entryId: entries.id,
      subscriptionId: subscriptions.id,
      watermark: subscriptions.readWatermarkEntryId,
      readOverride: entryUserState.readOverride,
      starredAt: entryUserState.starredAt,
      savedAt: entryUserState.savedAt,
      ...RETURNING,
    })
    .from(entries)
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.feedId, entries.feedId), eq(subscriptions.userId, userId)),
    )
    .leftJoin(
      entryUserState,
      and(eq(entryUserState.entryId, entries.id), eq(entryUserState.userId, userId)),
    )
    .where(inArray(entries.id, unique))
    .for('update', { of: subscriptions });
  if (rows.length === unique.length) return rows.map(complete);

  const followed = new Set(rows.map((r) => r.entryId));
  const others = await tx
    .select({
      entryId: entries.id,
      readOverride: entryUserState.readOverride,
      starredAt: entryUserState.starredAt,
      savedAt: entryUserState.savedAt,
      ...RETURNING,
    })
    .from(entries)
    .leftJoin(
      entryUserState,
      and(eq(entryUserState.entryId, entries.id), eq(entryUserState.userId, userId)),
    )
    .where(
      and(
        inArray(
          entries.id,
          unique.filter((id) => !followed.has(id)),
        ),
        or(
          isNotNull(entryUserState.starredAt),
          isNotNull(entryUserState.savedAt),
          openFeeds.length > 0 ? inArray(entries.feedId, openFeeds) : undefined,
        ),
      ),
    );
  if (rows.length + others.length !== unique.length)
    throw new DomainError('not_found', 'Entry not found.');
  // Nothing of theirs is read until opened: a watermark of 0 says exactly that.
  const unfollowed = others.map((o) => ({ ...o, subscriptionId: null, watermark: 0 }));
  return [...rows, ...unfollowed].map(complete);
}

/** Writes changed columns for one user's entries, then removes rows left with no state. */
export async function upsertState(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  rows: { entryId: number; set: Partial<typeof entryUserState.$inferInsert> }[],
) {
  const now = ctx.clock.now();
  for (const { entryId, set } of rows) {
    await tx
      .insert(entryUserState)
      .values({ userId, entryId, updatedAt: now, ...set })
      .onConflictDoUpdate({
        target: [entryUserState.userId, entryUserState.entryId],
        set: { ...set, updatedAt: now },
      });
  }
  await deleteEmptyRows(
    tx,
    userId,
    rows.map((r) => r.entryId),
  );
}

/** Keeps entry_user_state sparse: a row with nothing in it is deleted. */
async function deleteEmptyRows(tx: Transaction, userId: string, entryIds: number[]) {
  if (entryIds.length === 0) return;
  await tx
    .delete(entryUserState)
    .where(
      and(
        eq(entryUserState.userId, userId),
        inArray(entryUserState.entryId, entryIds),
        isNull(entryUserState.readOverride),
        isNull(entryUserState.starredAt),
        isNull(entryUserState.savedAt),
        isNull(entryUserState.resurfaceAt),
        isNull(entryUserState.lastResurfacedAt),
        eq(entryUserState.resurfaceCount, 0),
      ),
    );
}

async function applyRead(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  read: boolean,
  openFeeds: number[] = [],
): Promise<{ changed: number; events: DomainEvent[] }> {
  {
    const contexts = await loadEntryContexts(tx, userId, entryIds, openFeeds);
    const changes: { entryId: number; set: { readOverride: ReadOverride } }[] = [];
    const events: DomainEvent[] = [];
    for (const c of contexts) {
      if (isRead(c.entryId, c.watermark, c.readOverride) === read) continue;
      const override = read
        ? overrideForMarkRead(c.entryId, c.watermark)
        : overrideForMarkUnread(c.entryId, c.watermark);
      changes.push({ entryId: c.entryId, set: { readOverride: override } });
      const payload = {
        entryId: c.entryId,
        subscriptionId: c.subscriptionId,
        previousOverride: c.readOverride,
        override,
      };
      events.push(read ? { type: 'entry.read', payload } : { type: 'entry.unread', payload });
    }
    await upsertState(tx, ctx, userId, changes);
    return { changed: changes.length, events };
  }
}

async function setRead(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  read: boolean,
  openFeeds: number[],
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const { changed, events } = await applyRead(tx, ctx, userId, entryIds, read, openFeeds);
    const group = await recordEvents(tx, ctx, userId, events);
    return { changed, group };
  });
}

/** Marks entries read. All-or-nothing: fails if any entry isn't theirs to act on. */
export function markRead(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  openFeeds: number[] = [],
) {
  return setRead(ctx, userId, entryIds, true, openFeeds);
}

/** Marks entries unread. All-or-nothing, like markRead. */
export function markUnread(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  openFeeds: number[] = [],
) {
  return setRead(ctx, userId, entryIds, false, openFeeds);
}

/** Moves saved articles that are back for another look on to their next date, if any. */
async function keepDue(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  contexts: EntryContext[],
): Promise<DomainEvent[]> {
  const now = ctx.clock.now();
  const due = contexts.filter(
    (c) => c.savedAt !== null && c.returning.at !== null && new Date(c.returning.at) <= now,
  );
  if (due.length === 0) return [];
  const pace = await paceOf(tx, userId);
  const kept = due.map(({ entryId, returning: previous }) => {
    const times = previous.times + 1;
    const next: ReturnState = {
      at: nextReturn(pace, times, now)?.toISOString() ?? null,
      times,
      lastAt: now.toISOString(),
    };
    return { entryId, previous, next };
  });
  await upsertState(
    tx,
    ctx,
    userId,
    kept.map((k) => ({ entryId: k.entryId, set: returnColumns(k.next) })),
  );
  return kept.map((payload) => ({ type: 'entry.kept', payload }));
}

/** Keeps saved articles that are back for another look: they return later, or stay for good. */
export async function keepSaved(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const contexts = await loadEntryContexts(tx, userId, entryIds, []);
    const events = await keepDue(tx, ctx, userId, contexts);
    const group = await recordEvents(tx, ctx, userId, events);
    return { changed: events.length, group };
  });
}

/**
 * The reader opened these articles: they are read, and ones that were back for another look have
 * had it. Each opening is also written down for the reading numbers (hygiene.ts), also when the
 * article was read already; that note is not an action, so undo never stops at it.
 */
export async function openEntries(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  openFeeds: number[] = [],
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const contexts = await loadEntryContexts(tx, userId, entryIds, openFeeds);
    const { events } = await applyRead(tx, ctx, userId, entryIds, true, openFeeds);
    events.push(...(await keepDue(tx, ctx, userId, contexts)));
    const group = await recordEvents(tx, ctx, userId, events);
    await recordEvents(
      tx,
      { clock: ctx.clock, ids: ctx.ids },
      userId,
      contexts.map(({ entryId, subscriptionId }) => ({
        type: 'entry.opened',
        payload: { entryId, subscriptionId },
      })),
      'view',
    );
    return { changed: events.length, group };
  });
}

type Flag = 'starred' | 'saved';

/** Stars, unstars, saves, or unsaves several entries as one action (one undo step). */
async function setFlags(
  ctx: CoreContext,
  userId: string,
  entryIds: number[],
  flag: Flag,
  on: boolean,
  openFeeds: number[],
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const contexts = await loadEntryContexts(tx, userId, entryIds, openFeeds);
    const value = on ? ctx.clock.now() : null;
    const first = flag === 'saved' && value ? nextReturn(await paceOf(tx, userId), 0, value) : null;
    const changes: { entryId: number; set: Partial<typeof entryUserState.$inferInsert> }[] = [];
    const events: DomainEvent[] = [];
    for (const c of contexts) {
      const previous = flag === 'starred' ? c.starredAt : c.savedAt;
      if ((previous !== null) === on) continue;
      changes.push({
        entryId: c.entryId,
        set:
          flag === 'starred'
            ? { starredAt: value }
            : {
                savedAt: value,
                resurfaceAt: first,
                resurfaceCount: 0,
                lastResurfacedAt: null,
              },
      });
      const payload = { entryId: c.entryId, previousAt: previous ? previous.toISOString() : null };
      events.push(
        flag === 'starred'
          ? { type: on ? 'entry.starred' : 'entry.unstarred', payload }
          : {
              type: on ? 'entry.saved' : 'entry.unsaved',
              payload: { ...payload, returning: c.returning },
            },
      );
    }
    await upsertState(tx, ctx, userId, changes);
    const group = await recordEvents(tx, ctx, userId, events);
    return { changed: changes.length, group };
  });
}

const ids = (entryIds: number | number[]) => (Array.isArray(entryIds) ? entryIds : [entryIds]);

/** Stars or unstars one or several entries. All-or-nothing, like markRead. */
export function setStarred(
  ctx: CoreContext,
  userId: string,
  entryIds: number | number[],
  starred: boolean,
  openFeeds: number[] = [],
) {
  return setFlags(ctx, userId, ids(entryIds), 'starred', starred, openFeeds);
}

/** Saves for later, or unsaves, one or several entries. */
export function setSaved(
  ctx: CoreContext,
  userId: string,
  entryIds: number | number[],
  saved: boolean,
  openFeeds: number[] = [],
) {
  return setFlags(ctx, userId, ids(entryIds), 'saved', saved, openFeeds);
}

/**
 * Marks every entry of a subscription read, up to `upToEntryId` (default: the newest
 * entry). Moves the watermark forward and clears read exceptions at or below `upToEntryId`
 * (see watermarkForMarkAllRead). One cheap update, however many entries there are.
 */
export async function markAllRead(
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
  upToEntryId?: number,
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const owned = await getOwnedSubscription(tx, userId, subscriptionId);
    const { changed, event } = await markSubscriptionRead(tx, ctx, userId, owned.id, upToEntryId);
    const group = await recordEvents(tx, ctx, userId, event ? [event] : []);
    return { changed, group };
  });
}

/** The work of markAllRead inside a caller's transaction; returns the event to record. */
async function markSubscriptionRead(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  subscriptionId: string,
  upToEntryId?: number,
): Promise<{ changed: number; event: DomainEvent | null }> {
  {
    // Lock the subscription so concurrent read changes see a consistent watermark.
    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)))
      .for('update');
    if (!sub) throw new DomainError('not_found', 'Subscription not found.');

    let upTo = upToEntryId;
    if (upTo === undefined) {
      const [newest] = await tx
        .select({ id: max(entries.id) })
        .from(entries)
        .where(eq(entries.feedId, sub.feedId));
      upTo = newest?.id ?? 0;
    }

    const cleared = await tx
      .select({ entryId: entryUserState.entryId, override: entryUserState.readOverride })
      .from(entryUserState)
      .innerJoin(entries, eq(entries.id, entryUserState.entryId))
      .where(
        and(
          eq(entryUserState.userId, userId),
          eq(entries.feedId, sub.feedId),
          lte(entries.id, upTo),
          isNotNull(entryUserState.readOverride),
        ),
      );
    // An entry above the watermark counts as unread; exceptions say otherwise.
    const watermark = watermarkForMarkAllRead(sub.readWatermarkEntryId, upTo);
    const unreadBefore = await countUnreadUpTo(
      tx,
      userId,
      sub.feedId,
      sub.readWatermarkEntryId,
      upTo,
    );
    if (watermark === sub.readWatermarkEntryId && unreadBefore === 0) {
      return { changed: 0, event: null };
    }

    const clearedIds = cleared.map((c) => c.entryId);
    if (clearedIds.length > 0) {
      await tx
        .update(entryUserState)
        .set({ readOverride: null, updatedAt: ctx.clock.now() })
        .where(and(eq(entryUserState.userId, userId), inArray(entryUserState.entryId, clearedIds)));
      await deleteEmptyRows(tx, userId, clearedIds);
    }
    await tx
      .update(subscriptions)
      .set({ readWatermarkEntryId: watermark, updatedAt: ctx.clock.now() })
      .where(eq(subscriptions.id, sub.id));

    return {
      changed: unreadBefore,
      event: {
        type: 'subscription.marked_all_read',
        payload: {
          subscriptionId: sub.id,
          previousWatermark: sub.readWatermarkEntryId,
          watermark,
          clearedOverrides: cleared.flatMap((c) =>
            c.override === null ? [] : [{ entryId: c.entryId, override: c.override }],
          ),
        },
      },
    };
  }
}

/** The most entries a filtered view (a tag, say) marks read one by one in one action. */
export const MAX_VIEW_MARK_READ = 5000;

/**
 * Marks everything in a view read, up to `upToEntryId` (the newest entry the reader had
 * loaded, so entries arriving meanwhile stay unread). One action, so one undo step.
 *
 * - Whole subscriptions (everything, a folder, a feed): each watermark moves; cheap however
 *   many entries there are.
 * - Other views (a tag, starred): matching unread entries are marked one by one, since
 *   moving a watermark would also mark entries outside the view.
 */
export async function markViewRead(
  ctx: CoreContext,
  userId: string,
  query: Query,
  upToEntryId: number,
): Promise<ChangeResult> {
  return ctx.db.transaction(async (tx) => {
    const scope = subscriptionScope(query);
    const events: DomainEvent[] = [];
    let changed = 0;
    if (scope) {
      const subs = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.userId, userId),
            scope.kind === 'subscription'
              ? eq(subscriptions.id, scope.subscriptionId)
              : scope.kind === 'folder'
                ? sql`${subscriptions.folderId} in (select id from folders where user_id = ${userId}::uuid and (id = ${scope.folderId}::uuid or parent_id = ${scope.folderId}::uuid))`
                : undefined,
          ),
        )
        .orderBy(subscriptions.id);
      if (scope.kind === 'subscription' && subs.length === 0) {
        throw new DomainError('not_found', 'Subscription not found.');
      }
      for (const sub of subs) {
        const r = await markSubscriptionRead(tx, ctx, userId, sub.id, upToEntryId);
        changed += r.changed;
        if (r.event) events.push(r.event);
      }
    } else {
      const matching = await tx.execute<{ id: string }>(sql`
        select e.id from entries e
        join subscriptions s on s.feed_id = e.feed_id and s.user_id = ${userId}::uuid
        left join entry_user_state u on u.entry_id = e.id and u.user_id = ${userId}::uuid
        where e.sanitizer_version > 0 and e.id <= ${upToEntryId}
          and not coalesce(u.read_override, e.id <= s.read_watermark_entry_id)
          and ${compileQuery(query, userId, { now: ctx.clock.now() })}
        order by e.id desc
        limit ${MAX_VIEW_MARK_READ}`);
      const r = await applyRead(
        tx,
        ctx,
        userId,
        matching.rows.map((row) => Number(row.id)),
        true,
      );
      changed = r.changed;
      events.push(...r.events);
    }
    const group = await recordEvents(tx, ctx, userId, events);
    return { changed, group };
  });
}

/** The query as a set of whole subscriptions, or null when it filters within them. */
function subscriptionScope(
  query: Query,
):
  | { kind: 'all' }
  | { kind: 'subscription'; subscriptionId: string }
  | { kind: 'folder'; folderId: string }
  | null {
  if (query.kind === 'all') return { kind: 'all' };
  if (query.kind === 'subscription')
    return { kind: 'subscription', subscriptionId: query.subscriptionId };
  if (query.kind === 'folder') return { kind: 'folder', folderId: query.folderId };
  return null;
}

/** Unread entries of a feed with id <= upTo, for a given watermark (used for no-op checks). */
async function countUnreadUpTo(
  tx: Transaction,
  userId: string,
  feedId: number,
  watermark: number,
  upTo: number,
): Promise<number> {
  const [row] = await tx
    .execute<{ n: string }>(
      sql`
    select count(*) as n
    from ${entries} e
    left join ${entryUserState} u on u.entry_id = e.id and u.user_id = ${userId}
    where e.feed_id = ${feedId} and e.id <= ${upTo}
      and not coalesce(u.read_override, e.id <= ${watermark})`,
    )
    .then((r) => r.rows);
  return Number(row?.n ?? 0);
}
