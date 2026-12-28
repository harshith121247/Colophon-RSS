/**
 * Hook 1: the event log (CLAUDE.md §5).
 *
 * Every user-state change writes an event in the same transaction as the change. Each
 * payload carries enough "before" information to compute the inverse, so global undo
 * (Phase 6) can append a compensating event instead of deleting history.
 */
import type { Transaction } from '@colophon/db';
import { userEvents } from '@colophon/db';
import type { CoreContext } from './context';
import type { ReadOverride } from './read-state';

export interface EventPayloads {
  'subscription.created': {
    subscriptionId: string;
    feedId: number;
    folderId: string | null;
    customTitle: string | null;
  };
  'subscription.deleted': {
    subscriptionId: string;
    feedId: number;
    folderId: string | null;
    customTitle: string | null;
    readWatermarkEntryId: number;
  };
  'subscription.moved': {
    subscriptionId: string;
    fromFolderId: string | null;
    toFolderId: string | null;
  };
  'subscription.renamed': { subscriptionId: string; from: string | null; to: string | null };
  /** Undo of a mark-all-read: the watermark goes back and cleared exceptions return. */
  'subscription.watermark_restored': {
    subscriptionId: string;
    from: number;
    to: number;
    restoredOverrides: { entryId: number; override: boolean }[];
  };
  /** A system merge moved the subscription from a duplicate feed (ADR 0011). */
  'subscription.feed_changed': {
    subscriptionId: string;
    fromFeedId: number;
    toFeedId: number;
    previousWatermark: number;
    watermark: number;
  };
  'subscription.marked_all_read': {
    subscriptionId: string;
    previousWatermark: number;
    watermark: number;
    /** Exceptions that were cleared, so undo can restore them exactly. */
    clearedOverrides: { entryId: number; override: boolean }[];
  };
  /** "Keep it" on a tidying suggestion: when it may be suggested again. */
  'subscription.kept': { subscriptionId: string; from: string | null; to: string | null };
  'folder.created': { folderId: string; name: string; parentId: string | null };
  'folder.renamed': { folderId: string; from: string; to: string };
  'folder.deleted': {
    folderId: string;
    name: string;
    parentId: string | null;
    position: number;
    childFolders: { id: string; name: string; position: number }[];
    /** Subscriptions that lived in this folder or its children (moved to the root). */
    subscriptions: { id: string; folderId: string }[];
  };
  'tag.created': { tagId: string; name: string };
  'tag.renamed': { tagId: string; from: string; to: string };
  /** Snapshots the tagged entries so undo can put the tag back on them. */
  'tag.deleted': { tagId: string; name: string; entryIds: number[] };
  'smart_folder.created': SmartFolderPayload;
  'smart_folder.updated': {
    smartFolderId: string;
    from: { name: string; query: string };
    to: { name: string; query: string };
  };
  'smart_folder.deleted': SmartFolderPayload;
  'entry.tagged': { entryId: number; tagId: string };
  'entry.untagged': { entryId: number; tagId: string };
  'entry.read': EntryReadPayload;
  'entry.unread': EntryReadPayload;
  'entry.starred': EntryFlagPayload;
  'entry.unstarred': EntryFlagPayload;
  'entry.saved': EntrySavedPayload;
  'entry.unsaved': EntrySavedPayload;
  /** A saved article that was back for another look was kept, so its next date is set. */
  'entry.kept': { entryId: number; previous: ReturnState; next: ReturnState };
  /** An article was opened. Changes nothing, so its source is `view` and undo skips it. */
  'entry.opened': { entryId: number; subscriptionId: string | null };
}

interface SmartFolderPayload {
  smartFolderId: string;
  name: string;
  query: string;
  position: number;
}

interface EntryReadPayload {
  entryId: number;
  /** Null for an article met while exploring, from a feed the reader doesn't follow. */
  subscriptionId: string | null;
  previousOverride: ReadOverride;
  override: ReadOverride;
}

interface EntryFlagPayload {
  entryId: number;
  /** The previous timestamp (ISO 8601), or null if the flag was off. */
  previousAt: string | null;
}

/** When a saved article comes back for another look, how often it has, and when last. */
export interface ReturnState {
  at: string | null;
  times: number;
  lastAt: string | null;
}

interface EntrySavedPayload extends EntryFlagPayload {
  /** As it was before; missing in events older than ADR 0017. */
  returning?: ReturnState;
}

export type EventType = keyof EventPayloads;

export type DomainEvent = {
  [K in EventType]: { type: K; payload: EventPayloads[K] };
}[EventType];

/** Who caused the change. */
export type EventSource = 'user' | 'api' | 'system' | 'undo' | 'view';

export interface RecordedGroup {
  groupId: string;
  count: number;
}

/**
 * Appends events for one user action. All events share a group, so the action is undone
 * as a unit. Must be called with the transaction that made the change.
 */
export async function recordEvents(
  tx: Transaction,
  ctx: Pick<CoreContext, 'clock' | 'ids' | 'eventGroupId'>,
  userId: string,
  events: DomainEvent[],
  source: EventSource = 'user',
  /** For compensating events: the group they undo. */
  undoesGroupId: string | null = null,
): Promise<RecordedGroup | null> {
  if (events.length === 0) return null;
  // Compensating events always get their own group; see CoreContext.eventGroupId.
  const groupId = source !== 'undo' && ctx.eventGroupId ? ctx.eventGroupId : ctx.ids.uuidv7();
  const occurredAt = ctx.clock.now();
  await tx.insert(userEvents).values(
    events.map((e) => ({
      userId,
      groupId,
      type: e.type,
      payload: e.payload as unknown as Record<string, unknown>,
      source,
      undoesGroupId,
      occurredAt,
    })),
  );
  return { groupId, count: events.length };
}
