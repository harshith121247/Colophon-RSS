/**
 * Global undo (Phase 6, ADR 0011). The newest action of the last day that hasn't been
 * undone is reversed by applying the inverse of each of its events, recorded as new
 * events marked `undoes_group_id`: history is never deleted. System actions (feed merges)
 * and undo itself are not undoable. Each inverse tolerates the world having moved on
 * (an entry removed by retention, a folder deleted since): what can't be restored is
 * skipped rather than failing the whole undo.
 */
import {
  entries,
  entryTags,
  entryUserState,
  feeds,
  folders,
  importJobs,
  smartFolders,
  subscriptions,
  tags,
  userEvents,
  users,
  type Transaction,
} from '@colophon/db';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { recordEvents, type DomainEvent, type EventPayloads, type EventType } from '../events';
import { returnColumns, upsertState } from './entry-state';

/** How far back undo reaches, and how many actions it can step back through. */
export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;
export const UNDO_MAX_STEPS = 50;

export interface UndoPreview {
  groupId: string;
  /** Plain words for the action, e.g. "Mark 300 articles as read". */
  label: string;
  occurredAt: Date;
}

interface StoredEvent {
  type: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
}

/** The action undo would reverse next, or null when there is none in reach. */
export async function peekUndo(ctx: CoreContext, userId: string): Promise<UndoPreview | null> {
  const target = await findTarget(ctx.db, ctx, userId);
  return target
    ? { groupId: target.groupId, label: describe(target.events), occurredAt: target.occurredAt }
    : null;
}

/** Reverses the newest undoable action. Returns what was undone, or null if nothing was. */
export async function undoLast(ctx: CoreContext, userId: string): Promise<UndoPreview | null> {
  try {
    return await ctx.db.transaction(async (tx) => {
      // One undo at a time per user, so two clicks can't reverse the same action twice.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const target = await findTarget(tx, ctx, userId);
      if (!target) return null;
      // An import still adding feeds would keep writing to the group being undone.
      const [running] = await tx
        .select({ id: importJobs.id })
        .from(importJobs)
        .where(
          and(
            eq(importJobs.id, target.groupId),
            inArray(importJobs.status, ['pending', 'running']),
          ),
        )
        .limit(1);
      if (running) {
        throw new DomainError(
          'conflict',
          'Your import is still running. Undo it once it finishes.',
        );
      }
      const compensating: DomainEvent[] = [];
      // Newest event first: the exact reverse order of how the action happened.
      for (const event of [...target.events].reverse()) {
        compensating.push(...(await invert(tx, ctx, userId, event)));
      }
      await recordEvents(tx, ctx, userId, compensating, 'undo', target.groupId);
      return {
        groupId: target.groupId,
        label: describe(target.events),
        occurredAt: target.occurredAt,
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new DomainError(
        'conflict',
        "Can't undo: something with the same name exists now. Rename it and try again.",
      );
    }
    throw err;
  }
}

async function findTarget(db: Transaction | CoreContext['db'], ctx: CoreContext, userId: string) {
  const since = new Date(ctx.clock.nowMs() - UNDO_WINDOW_MS);
  const groups = await db.execute<{ groupId: string; occurredAt: string | Date }>(sql`
    select g.group_id as "groupId", g.occurred_at as "occurredAt"
    from (
      select group_id, max(occurred_at) as occurred_at, max(id) as last_id
      from ${userEvents}
      where user_id = ${userId}::uuid and source in ('user', 'api') and occurred_at >= ${since}
      group by group_id
      order by max(occurred_at) desc, max(id) desc
      limit ${UNDO_MAX_STEPS}
    ) g
    where not exists (
      select 1 from ${userEvents} u
      where u.user_id = ${userId}::uuid and u.undoes_group_id = g.group_id and u.occurred_at >= ${since})
    order by g.occurred_at desc, g.last_id desc
    limit 1`);
  const group = groups.rows[0];
  if (!group) return null;
  const events = (await db
    .select({
      type: userEvents.type,
      payload: userEvents.payload,
      occurredAt: userEvents.occurredAt,
    })
    .from(userEvents)
    .where(
      and(
        eq(userEvents.userId, userId),
        eq(userEvents.groupId, group.groupId),
        sql`${userEvents.occurredAt} >= ${since}`,
      ),
    )
    .orderBy(userEvents.id)) as StoredEvent[];
  return {
    groupId: group.groupId,
    occurredAt: group.occurredAt instanceof Date ? group.occurredAt : new Date(group.occurredAt),
    events,
  };
}

/** "an article", "3 articles": one action reads as words, not "1 article". */
const plural = (n: number, one: string, many: string) =>
  n === 1 ? `${/^[aeiou]/i.test(one) ? 'an' : 'a'} ${one}` : `${String(n)} ${many}`;

/** Plain words for an action, from its events. */
export function describe(events: { type: string }[]): string {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const [type = '', n = 0] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  switch (type) {
    case 'entry.read':
      return `Mark ${plural(n, 'article', 'articles')} as read`;
    case 'entry.unread':
      return `Mark ${plural(n, 'article', 'articles')} as unread`;
    case 'entry.starred':
      return `Star ${plural(n, 'article', 'articles')}`;
    case 'entry.unstarred':
      return `Unstar ${plural(n, 'article', 'articles')}`;
    case 'entry.saved':
      return `Save ${plural(n, 'article', 'articles')} for later`;
    case 'entry.unsaved':
      return `Remove ${plural(n, 'article', 'articles')} from saved`;
    case 'entry.kept':
      return `Keep ${plural(n, 'saved article', 'saved articles')}`;
    case 'subscription.kept':
      return 'Keep a feed';
    case 'subscription.marked_all_read':
      return n === 1 ? 'Mark all as read' : `Mark all as read in ${plural(n, 'feed', 'feeds')}`;
    case 'subscription.created':
      return n === 1 ? 'Follow a feed' : `Follow ${plural(n, 'feed', 'feeds')}`;
    case 'subscription.deleted':
      return n === 1 ? 'Unfollow a feed' : `Unfollow ${plural(n, 'feed', 'feeds')}`;
    case 'subscription.moved':
      return n === 1 ? 'Move a feed' : `Move ${plural(n, 'feed', 'feeds')}`;
    case 'subscription.renamed':
      return 'Rename a feed';
    case 'folder.created':
      return 'Create a folder';
    case 'folder.renamed':
      return 'Rename a folder';
    case 'folder.deleted':
      return 'Delete a folder';
    case 'tag.created':
      return 'Create a tag';
    case 'tag.renamed':
      return 'Rename a tag';
    case 'tag.deleted':
      return 'Delete a tag';
    case 'entry.tagged':
    case 'entry.untagged':
      return 'Change tags';
    case 'smart_folder.created':
      return 'Create a smart folder';
    case 'smart_folder.updated':
      return 'Edit a smart folder';
    case 'smart_folder.deleted':
      return 'Delete a smart folder';
    default:
      return 'Last action';
  }
}

const OPPOSITE: Partial<Record<EventType, EventType>> = {
  'entry.read': 'entry.unread',
  'entry.unread': 'entry.read',
  'entry.starred': 'entry.unstarred',
  'entry.unstarred': 'entry.starred',
  'entry.saved': 'entry.unsaved',
  'entry.unsaved': 'entry.saved',
};

async function entryExists(tx: Transaction, entryId: number): Promise<boolean> {
  return (
    (await tx.select({ id: entries.id }).from(entries).where(eq(entries.id, entryId))).length > 0
  );
}

async function ownedFolderExists(
  tx: Transaction,
  userId: string,
  folderId: string | null,
): Promise<boolean> {
  if (!folderId) return false;
  return (
    (
      await tx
        .select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
    ).length > 0
  );
}

async function currentState(tx: Transaction, userId: string, entryId: number) {
  const [row] = await tx
    .select()
    .from(entryUserState)
    .where(and(eq(entryUserState.userId, userId), eq(entryUserState.entryId, entryId)));
  return row;
}

/** Applies the inverse of one event and returns the compensating events it produced. */
async function invert(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  event: StoredEvent,
): Promise<DomainEvent[]> {
  const now = ctx.clock.now();
  const type = event.type as EventType;
  switch (type) {
    case 'entry.read':
    case 'entry.unread': {
      const p = event.payload as unknown as EventPayloads['entry.read'];
      if (p.subscriptionId !== null) {
        const sub = await tx.query.subscriptions.findFirst({
          where: and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)),
        });
        if (!sub) return [];
      }
      if (!(await entryExists(tx, p.entryId))) return [];
      const current = (await currentState(tx, userId, p.entryId))?.readOverride ?? null;
      await upsertState(tx, ctx, userId, [
        { entryId: p.entryId, set: { readOverride: p.previousOverride } },
      ]);
      return [
        {
          type: OPPOSITE[type] as 'entry.read',
          payload: {
            entryId: p.entryId,
            subscriptionId: p.subscriptionId,
            previousOverride: current,
            override: p.previousOverride,
          },
        },
      ];
    }
    case 'entry.starred':
    case 'entry.unstarred':
    case 'entry.saved':
    case 'entry.unsaved': {
      const p = event.payload as unknown as EventPayloads['entry.saved'];
      if (!(await entryExists(tx, p.entryId))) return [];
      const star = type === 'entry.starred' || type === 'entry.unstarred';
      const state = await currentState(tx, userId, p.entryId);
      const current = (star ? state?.starredAt : state?.savedAt) ?? null;
      const restored = p.previousAt ? new Date(p.previousAt) : null;
      await upsertState(tx, ctx, userId, [
        {
          entryId: p.entryId,
          set: star
            ? { starredAt: restored }
            : { savedAt: restored, ...returnColumns(p.returning) },
        },
      ]);
      return [
        {
          type: OPPOSITE[type] as 'entry.starred',
          payload: { entryId: p.entryId, previousAt: current ? current.toISOString() : null },
        },
      ];
    }
    case 'entry.kept': {
      const p = event.payload as unknown as EventPayloads['entry.kept'];
      const state = await currentState(tx, userId, p.entryId);
      // Let go since: there is no date to put back.
      if (!state?.savedAt) return [];
      await upsertState(tx, ctx, userId, [{ entryId: p.entryId, set: returnColumns(p.previous) }]);
      return [
        {
          type: 'entry.kept',
          payload: { entryId: p.entryId, previous: p.next, next: p.previous },
        },
      ];
    }
    case 'subscription.kept': {
      const p = event.payload as unknown as EventPayloads['subscription.kept'];
      const restored = await tx
        .update(subscriptions)
        .set({ tidySnoozedUntil: p.from ? new Date(p.from) : null, updatedAt: now })
        .where(and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)))
        .returning({ id: subscriptions.id });
      return restored.length === 0
        ? []
        : [
            {
              type: 'subscription.kept',
              payload: { subscriptionId: p.subscriptionId, from: p.to, to: p.from },
            },
          ];
    }
    case 'subscription.created': {
      const p = event.payload as unknown as EventPayloads['subscription.created'];
      const sub = await tx.query.subscriptions.findFirst({
        where: and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)),
      });
      if (!sub) return [];
      await tx.delete(subscriptions).where(eq(subscriptions.id, sub.id));
      return [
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
      ];
    }
    case 'subscription.deleted': {
      const p = event.payload as unknown as EventPayloads['subscription.deleted'];
      const again = await tx.query.subscriptions.findFirst({
        where: and(eq(subscriptions.userId, userId), eq(subscriptions.feedId, p.feedId)),
      });
      const feed = await tx.query.feeds.findFirst({ where: eq(feeds.id, p.feedId) });
      if (again || !feed) return [];
      const folderId = (await ownedFolderExists(tx, userId, p.folderId)) ? p.folderId : null;
      await tx.insert(subscriptions).values({
        id: p.subscriptionId,
        userId,
        feedId: p.feedId,
        folderId,
        customTitle: p.customTitle,
        readWatermarkEntryId: p.readWatermarkEntryId,
        createdAt: now,
        updatedAt: now,
      });
      return [
        {
          type: 'subscription.created',
          payload: {
            subscriptionId: p.subscriptionId,
            feedId: p.feedId,
            folderId,
            customTitle: p.customTitle,
          },
        },
      ];
    }
    case 'subscription.moved': {
      const p = event.payload as unknown as EventPayloads['subscription.moved'];
      const sub = await tx.query.subscriptions.findFirst({
        where: and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)),
      });
      if (!sub) return [];
      const back = (await ownedFolderExists(tx, userId, p.fromFolderId)) ? p.fromFolderId : null;
      if (sub.folderId === back) return [];
      await tx
        .update(subscriptions)
        .set({ folderId: back, updatedAt: now })
        .where(eq(subscriptions.id, sub.id));
      return [
        {
          type: 'subscription.moved',
          payload: { subscriptionId: sub.id, fromFolderId: sub.folderId, toFolderId: back },
        },
      ];
    }
    case 'subscription.renamed': {
      const p = event.payload as unknown as EventPayloads['subscription.renamed'];
      const sub = await tx.query.subscriptions.findFirst({
        where: and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)),
      });
      if (!sub) return [];
      await tx
        .update(subscriptions)
        .set({ customTitle: p.from, updatedAt: now })
        .where(eq(subscriptions.id, sub.id));
      return [
        {
          type: 'subscription.renamed',
          payload: { subscriptionId: sub.id, from: sub.customTitle, to: p.from },
        },
      ];
    }
    case 'subscription.marked_all_read': {
      const p = event.payload as unknown as EventPayloads['subscription.marked_all_read'];
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.id, p.subscriptionId), eq(subscriptions.userId, userId)))
        .for('update');
      if (!sub) return [];
      await tx
        .update(subscriptions)
        .set({ readWatermarkEntryId: p.previousWatermark, updatedAt: now })
        .where(eq(subscriptions.id, sub.id));
      const restorable = p.clearedOverrides.length
        ? (
            await tx
              .select({ id: entries.id })
              .from(entries)
              .where(
                inArray(
                  entries.id,
                  p.clearedOverrides.map((o) => o.entryId),
                ),
              )
          ).map((r) => r.id)
        : [];
      const restored = p.clearedOverrides.filter((o) => restorable.includes(o.entryId));
      await upsertState(
        tx,
        ctx,
        userId,
        restored.map((o) => ({ entryId: o.entryId, set: { readOverride: o.override } })),
      );
      return [
        {
          type: 'subscription.watermark_restored',
          payload: {
            subscriptionId: sub.id,
            from: sub.readWatermarkEntryId,
            to: p.previousWatermark,
            restoredOverrides: restored,
          },
        },
      ];
    }
    case 'folder.created': {
      const p = event.payload as unknown as EventPayloads['folder.created'];
      return deleteFolderTree(tx, ctx, userId, p.folderId);
    }
    case 'folder.renamed': {
      const p = event.payload as unknown as EventPayloads['folder.renamed'];
      if (!(await ownedFolderExists(tx, userId, p.folderId))) return [];
      await tx
        .update(folders)
        .set({ name: p.from, updatedAt: now })
        .where(eq(folders.id, p.folderId));
      return [
        { type: 'folder.renamed', payload: { folderId: p.folderId, from: p.to, to: p.from } },
      ];
    }
    case 'folder.deleted': {
      const p = event.payload as unknown as EventPayloads['folder.deleted'];
      if (await ownedFolderExists(tx, userId, p.folderId)) return [];
      const parentId = (await ownedFolderExists(tx, userId, p.parentId)) ? p.parentId : null;
      const out: DomainEvent[] = [];
      await tx.insert(folders).values({
        id: p.folderId,
        userId,
        parentId,
        name: p.name,
        position: p.position,
        createdAt: now,
        updatedAt: now,
      });
      out.push({
        type: 'folder.created',
        payload: { folderId: p.folderId, name: p.name, parentId },
      });
      for (const child of p.childFolders) {
        await tx.insert(folders).values({
          id: child.id,
          userId,
          parentId: p.folderId,
          name: child.name,
          position: child.position,
          createdAt: now,
          updatedAt: now,
        });
        out.push({
          type: 'folder.created',
          payload: { folderId: child.id, name: child.name, parentId: p.folderId },
        });
      }
      for (const s of p.subscriptions) {
        // Only subscriptions still at the root go back: one moved since stays where it is.
        const moved = await tx
          .update(subscriptions)
          .set({ folderId: s.folderId, updatedAt: now })
          .where(
            and(
              eq(subscriptions.id, s.id),
              eq(subscriptions.userId, userId),
              isNull(subscriptions.folderId),
            ),
          )
          .returning({ id: subscriptions.id });
        if (moved.length) {
          out.push({
            type: 'subscription.moved',
            payload: { subscriptionId: s.id, fromFolderId: null, toFolderId: s.folderId },
          });
        }
      }
      return out;
    }
    case 'tag.created': {
      const p = event.payload as unknown as EventPayloads['tag.created'];
      const tag = await tx.query.tags.findFirst({
        where: and(eq(tags.id, p.tagId), eq(tags.userId, userId)),
      });
      if (!tag) return [];
      const tagged = await tx
        .select({ entryId: entryTags.entryId })
        .from(entryTags)
        .where(eq(entryTags.tagId, tag.id));
      await tx.delete(tags).where(eq(tags.id, tag.id));
      return [
        {
          type: 'tag.deleted',
          payload: { tagId: tag.id, name: tag.name, entryIds: tagged.map((t) => t.entryId) },
        },
      ];
    }
    case 'tag.renamed': {
      const p = event.payload as unknown as EventPayloads['tag.renamed'];
      const tag = await tx.query.tags.findFirst({
        where: and(eq(tags.id, p.tagId), eq(tags.userId, userId)),
      });
      if (!tag) return [];
      await tx.update(tags).set({ name: p.from }).where(eq(tags.id, tag.id));
      return [{ type: 'tag.renamed', payload: { tagId: tag.id, from: tag.name, to: p.from } }];
    }
    case 'tag.deleted': {
      const p = event.payload as unknown as EventPayloads['tag.deleted'];
      if (await tx.query.tags.findFirst({ where: eq(tags.id, p.tagId) })) return [];
      await tx.insert(tags).values({ id: p.tagId, userId, name: p.name, createdAt: now });
      const out: DomainEvent[] = [
        { type: 'tag.created', payload: { tagId: p.tagId, name: p.name } },
      ];
      const alive = p.entryIds.length
        ? (
            await tx.select({ id: entries.id }).from(entries).where(inArray(entries.id, p.entryIds))
          ).map((r) => r.id)
        : [];
      if (alive.length) {
        await tx
          .insert(entryTags)
          .values(alive.map((entryId) => ({ userId, entryId, tagId: p.tagId })));
        out.push(
          ...alive.map((entryId): DomainEvent => ({
            type: 'entry.tagged',
            payload: { entryId, tagId: p.tagId },
          })),
        );
      }
      return out;
    }
    case 'smart_folder.created': {
      const p = event.payload as unknown as EventPayloads['smart_folder.created'];
      const removed = await tx
        .delete(smartFolders)
        .where(and(eq(smartFolders.id, p.smartFolderId), eq(smartFolders.userId, userId)))
        .returning();
      const gone = removed[0];
      if (!gone) return [];
      return [
        {
          type: 'smart_folder.deleted',
          payload: {
            smartFolderId: gone.id,
            name: gone.name,
            query: gone.query,
            position: gone.position,
          },
        },
      ];
    }
    case 'smart_folder.updated': {
      const p = event.payload as unknown as EventPayloads['smart_folder.updated'];
      const current = await tx.query.smartFolders.findFirst({
        where: and(eq(smartFolders.id, p.smartFolderId), eq(smartFolders.userId, userId)),
      });
      if (!current) return [];
      await tx
        .update(smartFolders)
        .set({ name: p.from.name, query: p.from.query, updatedAt: now })
        .where(eq(smartFolders.id, current.id));
      return [
        {
          type: 'smart_folder.updated',
          payload: {
            smartFolderId: current.id,
            from: { name: current.name, query: current.query },
            to: p.from,
          },
        },
      ];
    }
    case 'smart_folder.deleted': {
      const p = event.payload as unknown as EventPayloads['smart_folder.deleted'];
      if (await tx.query.smartFolders.findFirst({ where: eq(smartFolders.id, p.smartFolderId) }))
        return [];
      await tx.insert(smartFolders).values({
        id: p.smartFolderId,
        userId,
        name: p.name,
        query: p.query,
        position: p.position,
        createdAt: now,
        updatedAt: now,
      });
      return [{ type: 'smart_folder.created', payload: p }];
    }
    case 'entry.tagged': {
      const p = event.payload as unknown as EventPayloads['entry.tagged'];
      const removed = await tx
        .delete(entryTags)
        .where(
          and(
            eq(entryTags.userId, userId),
            eq(entryTags.entryId, p.entryId),
            eq(entryTags.tagId, p.tagId),
          ),
        )
        .returning({ entryId: entryTags.entryId });
      return removed.length ? [{ type: 'entry.untagged', payload: p }] : [];
    }
    case 'entry.untagged': {
      const p = event.payload as unknown as EventPayloads['entry.untagged'];
      const tag = await tx.query.tags.findFirst({
        where: and(eq(tags.id, p.tagId), eq(tags.userId, userId)),
      });
      if (!tag || !(await entryExists(tx, p.entryId))) return [];
      await tx
        .insert(entryTags)
        .values({ userId, entryId: p.entryId, tagId: p.tagId })
        .onConflictDoNothing();
      return [{ type: 'entry.tagged', payload: p }];
    }
    // Compensating and system events are never undo targets (only user/api groups are).
    case 'subscription.watermark_restored':
    case 'subscription.feed_changed':
    case 'entry.opened':
      return [];
  }
}

/** Deletes a folder and its children, moving their subscriptions to the root (undo of create). */
async function deleteFolderTree(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  folderId: string,
): Promise<DomainEvent[]> {
  const folder = await tx.query.folders.findFirst({
    where: and(eq(folders.id, folderId), eq(folders.userId, userId)),
  });
  if (!folder) return [];
  const children = await tx.query.folders.findMany({
    where: and(eq(folders.userId, userId), eq(folders.parentId, folderId)),
    columns: { id: true, name: true, position: true },
  });
  const ids = [folderId, ...children.map((c) => c.id)];
  // Read where each subscription lives before moving it, so the event can put it back.
  const inside = await tx
    .select({ id: subscriptions.id, folderId: subscriptions.folderId })
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), inArray(subscriptions.folderId, ids)));
  await tx
    .update(subscriptions)
    .set({ folderId: null, updatedAt: ctx.clock.now() })
    .where(and(eq(subscriptions.userId, userId), inArray(subscriptions.folderId, ids)));
  await tx
    .delete(folders)
    .where(
      and(eq(folders.userId, userId), or(eq(folders.id, folderId), eq(folders.parentId, folderId))),
    );
  return [
    {
      type: 'folder.deleted',
      payload: {
        folderId,
        name: folder.name,
        parentId: folder.parentId,
        position: folder.position,
        childFolders: children,
        subscriptions: inside.flatMap((sub) =>
          sub.folderId ? [{ id: sub.id, folderId: sub.folderId }] : [],
        ),
      },
    },
  ];
}
