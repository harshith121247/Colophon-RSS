/**
 * Smart folders: saved searches that sit in the sidebar like folders (Phase 7, ADR 0012).
 * The search is stored in its standard printed form, so it reads the same however it was
 * typed. Every change records an event, so undo covers them.
 */
import { assertWithinQuota } from '@colophon/contracts';
import { smartFolders } from '@colophon/db';
import { parseSearch, printSearch, type Search } from '@colophon/query-lang';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { recordEvents } from '../events';

/** Default when no limit is configured (QUOTA_MAX_SMART_FOLDERS). */
export const DEFAULT_MAX_SMART_FOLDERS = 50;

export interface SmartFolderView {
  id: string;
  name: string;
  /** The saved search, in standard form. */
  query: string;
  position: number;
  createdAt: Date;
}

const columns = {
  id: smartFolders.id,
  name: smartFolders.name,
  query: smartFolders.query,
  position: smartFolders.position,
  createdAt: smartFolders.createdAt,
};

function validName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') throw new DomainError('invalid', 'Give the smart folder a name.');
  if (trimmed.length > 100)
    throw new DomainError('invalid', 'Smart folder names can be up to 100 characters.');
  return trimmed;
}

/** Parses and normalizes a search for saving; an empty search would just be "everything". */
function normalized(query: string): string {
  const search = parseSearch(query);
  if (search.query.kind === 'all') {
    throw new DomainError('invalid', 'Give the smart folder a search, like folder:Tech is:unread.');
  }
  return printSearch(search);
}

const conflict = () =>
  new DomainError('conflict', 'You already have a smart folder with that name.');

export async function listSmartFolders(
  db: CoreContext['db'],
  userId: string,
): Promise<SmartFolderView[]> {
  return db
    .select(columns)
    .from(smartFolders)
    .where(eq(smartFolders.userId, userId))
    .orderBy(asc(smartFolders.position), asc(smartFolders.name));
}

export async function getSmartFolder(
  db: Pick<CoreContext['db'], 'select'>,
  userId: string,
  id: string,
): Promise<SmartFolderView> {
  const [folder] = await db
    .select(columns)
    .from(smartFolders)
    .where(and(eq(smartFolders.id, id), eq(smartFolders.userId, userId)))
    .limit(1);
  if (!folder) throw new DomainError('not_found', 'Smart folder not found.');
  return folder;
}

/** The saved search of a smart folder, parsed. */
export async function smartFolderSearch(
  db: CoreContext['db'],
  userId: string,
  id: string,
): Promise<Search> {
  return parseSearch((await getSmartFolder(db, userId, id)).query);
}

export async function createSmartFolder(
  ctx: CoreContext,
  userId: string,
  input: { name: string; query: string },
): Promise<SmartFolderView> {
  const name = validName(input.name);
  const query = normalized(input.query);
  try {
    return await ctx.db.transaction(async (tx) => {
      const [{ n, last } = { n: 0, last: -1 }] = await tx
        .select({
          n: sql<number>`count(*)::int`,
          last: sql<number>`coalesce(max(${smartFolders.position}), -1)::int`,
        })
        .from(smartFolders)
        .where(eq(smartFolders.userId, userId));
      const max = ctx.limits?.maxSmartFolders ?? DEFAULT_MAX_SMART_FOLDERS;
      assertWithinQuota(
        'smart_folders',
        n,
        max,
        `You can have up to ${String(max)} smart folders. Delete one to add another.`,
      );
      const now = ctx.clock.now();
      const [folder] = await tx
        .insert(smartFolders)
        .values({
          id: ctx.ids.uuidv7(),
          userId,
          name,
          query,
          position: last + 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning(columns);
      if (!folder) throw new Error('createSmartFolder: insert returned nothing');
      await recordEvents(tx, ctx, userId, [
        {
          type: 'smart_folder.created',
          payload: { smartFolderId: folder.id, name, query, position: folder.position },
        },
      ]);
      return folder;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict();
    throw err;
  }
}

export async function updateSmartFolder(
  ctx: CoreContext,
  userId: string,
  id: string,
  input: { name?: string; query?: string },
): Promise<SmartFolderView> {
  const name = input.name === undefined ? undefined : validName(input.name);
  const query = input.query === undefined ? undefined : normalized(input.query);
  try {
    return await ctx.db.transaction(async (tx) => {
      const current = await getSmartFolder(tx, userId, id);
      const to = { name: name ?? current.name, query: query ?? current.query };
      if (to.name === current.name && to.query === current.query) return current;
      const [updated] = await tx
        .update(smartFolders)
        .set({ ...to, updatedAt: ctx.clock.now() })
        .where(eq(smartFolders.id, id))
        .returning(columns);
      if (!updated) throw new Error('updateSmartFolder: update returned nothing');
      await recordEvents(tx, ctx, userId, [
        {
          type: 'smart_folder.updated',
          payload: { smartFolderId: id, from: { name: current.name, query: current.query }, to },
        },
      ]);
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict();
    throw err;
  }
}

export async function deleteSmartFolder(
  ctx: CoreContext,
  userId: string,
  id: string,
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const current = await getSmartFolder(tx, userId, id);
    await tx.delete(smartFolders).where(eq(smartFolders.id, id));
    await recordEvents(tx, ctx, userId, [
      {
        type: 'smart_folder.deleted',
        payload: {
          smartFolderId: id,
          name: current.name,
          query: current.query,
          position: current.position,
        },
      },
    ]);
  });
}
