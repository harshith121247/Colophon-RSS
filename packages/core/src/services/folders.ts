import { folders, subscriptions, type Transaction } from '@colophon/db';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { recordEvents } from '../events';

const MAX_NAME_LENGTH = 100;

function validName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new DomainError('invalid', 'Folder names cannot be empty.');
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new DomainError(
      'invalid',
      `Folder names can be at most ${String(MAX_NAME_LENGTH)} characters.`,
    );
  }
  return trimmed;
}

/** Loads a folder owned by `userId`, or throws not_found (also for other users' folders). */
export async function getOwnedFolder(
  tx: Transaction | CoreContext['db'],
  userId: string,
  folderId: string,
) {
  const folder = await tx.query.folders.findFirst({
    where: and(eq(folders.id, folderId), eq(folders.userId, userId)),
  });
  if (!folder) throw new DomainError('not_found', 'Folder not found.');
  return folder;
}

/** Creates a folder. Folders nest at most one level deep. */
export async function createFolder(
  ctx: CoreContext,
  userId: string,
  input: { name: string; parentId?: string | null },
) {
  const name = validName(input.name);
  try {
    return await ctx.db.transaction(async (tx) => {
      const parentId = input.parentId ?? null;
      if (parentId) {
        const parent = await getOwnedFolder(tx, userId, parentId);
        if (parent.parentId)
          throw new DomainError('invalid', 'Folders can only be nested one level deep.');
      }
      const now = ctx.clock.now();
      const [folder] = await tx
        .insert(folders)
        .values({ id: ctx.ids.uuidv7(), userId, parentId, name, createdAt: now, updatedAt: now })
        .returning();
      if (!folder) throw new Error('createFolder: insert returned nothing');
      await recordEvents(tx, ctx, userId, [
        { type: 'folder.created', payload: { folderId: folder.id, name, parentId } },
      ]);
      return folder;
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DomainError('conflict', 'A folder with that name already exists here.');
    throw err;
  }
}

/** The reader's folder with this name (ignoring case), made if there isn't one. */
export async function findOrCreateFolder(
  ctx: CoreContext,
  userId: string,
  input: { name: string; parentId?: string | null },
): Promise<string> {
  const parentId = input.parentId ?? null;
  const [existing] = await ctx.db
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.userId, userId),
        parentId ? eq(folders.parentId, parentId) : isNull(folders.parentId),
        sql`lower(${folders.name}) = lower(${input.name.trim()})`,
      ),
    )
    .limit(1);
  return existing?.id ?? (await createFolder(ctx, userId, { name: input.name, parentId })).id;
}

export async function renameFolder(
  ctx: CoreContext,
  userId: string,
  folderId: string,
  newName: string,
) {
  const name = validName(newName);
  try {
    return await ctx.db.transaction(async (tx) => {
      const folder = await getOwnedFolder(tx, userId, folderId);
      if (folder.name === name) return folder;
      const [updated] = await tx
        .update(folders)
        .set({ name, updatedAt: ctx.clock.now() })
        .where(eq(folders.id, folderId))
        .returning();
      if (!updated) throw new Error('renameFolder: update returned nothing');
      await recordEvents(tx, ctx, userId, [
        { type: 'folder.renamed', payload: { folderId, from: folder.name, to: name } },
      ]);
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DomainError('conflict', 'A folder with that name already exists here.');
    throw err;
  }
}

/**
 * Deletes a folder and its child folders. Subscriptions inside move to the root (they are
 * never deleted with a folder). The event snapshots everything needed to undo.
 */
export async function deleteFolder(ctx: CoreContext, userId: string, folderId: string) {
  return ctx.db.transaction(async (tx) => {
    const folder = await getOwnedFolder(tx, userId, folderId);
    const children = await tx.query.folders.findMany({
      where: and(eq(folders.userId, userId), eq(folders.parentId, folderId)),
      columns: { id: true, name: true, position: true },
    });
    const affectedFolderIds = [folderId, ...children.map((c) => c.id)];
    const affected = await tx
      .select({ id: subscriptions.id, folderId: subscriptions.folderId })
      .from(subscriptions)
      .where(
        and(eq(subscriptions.userId, userId), inArray(subscriptions.folderId, affectedFolderIds)),
      );

    await tx
      .update(subscriptions)
      .set({ folderId: null, updatedAt: ctx.clock.now() })
      .where(
        and(eq(subscriptions.userId, userId), inArray(subscriptions.folderId, affectedFolderIds)),
      );
    await tx
      .delete(folders)
      .where(
        and(
          eq(folders.userId, userId),
          or(eq(folders.id, folderId), eq(folders.parentId, folderId)),
        ),
      );

    await recordEvents(tx, ctx, userId, [
      {
        type: 'folder.deleted',
        payload: {
          folderId,
          name: folder.name,
          parentId: folder.parentId,
          position: folder.position,
          childFolders: children,
          subscriptions: affected.flatMap((s) =>
            s.folderId ? [{ id: s.id, folderId: s.folderId }] : [],
          ),
        },
      },
    ]);
  });
}

/** A user's folders, parents before children, then by position and name. */
export async function listFolders(db: CoreContext['db'], userId: string) {
  return db
    .select({
      id: folders.id,
      parentId: folders.parentId,
      name: folders.name,
      position: folders.position,
      createdAt: folders.createdAt,
    })
    .from(folders)
    .where(eq(folders.userId, userId))
    .orderBy(sql`${folders.parentId} is not null`, asc(folders.position), asc(folders.name));
}
