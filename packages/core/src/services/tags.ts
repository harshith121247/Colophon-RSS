/**
 * Tags: the user's own labels on entries. Each change records an event (hook 1) with what
 * undo needs; deleting a tag snapshots the entries it was on.
 */
import { assertWithinQuota } from '@colophon/contracts';
import { entries, entryTags, subscriptions, tags, type Transaction } from '@colophon/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { recordEvents, type DomainEvent } from '../events';

const MAX_NAME = 50;
/** Most tags one entry can carry (keeps the UI and queries sane). */
export const MAX_TAGS_PER_ENTRY = 20;
/** Most tags one user can have. */
export const MAX_TAGS = 500;

function validName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed) throw new DomainError('invalid', 'Tag names cannot be empty.');
  if (trimmed.length > MAX_NAME)
    throw new DomainError('invalid', `Tag names can be at most ${String(MAX_NAME)} characters.`);
  return trimmed;
}

async function getOwnedTag(tx: Transaction | CoreContext['db'], userId: string, tagId: string) {
  const tag = await tx.query.tags.findFirst({
    where: and(eq(tags.id, tagId), eq(tags.userId, userId)),
  });
  if (!tag) throw new DomainError('not_found', 'Tag not found.');
  return tag;
}

const conflict = () => new DomainError('conflict', 'You already have a tag with that name.');

export async function createTag(ctx: CoreContext, userId: string, name: string) {
  const clean = validName(name);
  try {
    return await ctx.db.transaction(async (tx) => {
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(tags)
        .where(eq(tags.userId, userId));
      assertWithinQuota(
        'tags',
        n,
        MAX_TAGS,
        `You can have up to ${String(MAX_TAGS)} tags. Delete some to add more.`,
      );
      const [tag] = await tx
        .insert(tags)
        .values({ id: ctx.ids.uuidv7(), userId, name: clean, createdAt: ctx.clock.now() })
        .returning();
      if (!tag) throw new Error('createTag: insert returned nothing');
      await recordEvents(tx, ctx, userId, [
        { type: 'tag.created', payload: { tagId: tag.id, name: clean } },
      ]);
      return tag;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict();
    throw err;
  }
}

export async function renameTag(ctx: CoreContext, userId: string, tagId: string, name: string) {
  const clean = validName(name);
  try {
    return await ctx.db.transaction(async (tx) => {
      const tag = await getOwnedTag(tx, userId, tagId);
      if (tag.name === clean) return tag;
      const [updated] = await tx
        .update(tags)
        .set({ name: clean })
        .where(eq(tags.id, tagId))
        .returning();
      if (!updated) throw new Error('renameTag: update returned nothing');
      await recordEvents(tx, ctx, userId, [
        { type: 'tag.renamed', payload: { tagId, from: tag.name, to: clean } },
      ]);
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict();
    throw err;
  }
}

export async function deleteTag(ctx: CoreContext, userId: string, tagId: string) {
  await ctx.db.transaction(async (tx) => {
    const tag = await getOwnedTag(tx, userId, tagId);
    const tagged = await tx
      .select({ entryId: entryTags.entryId })
      .from(entryTags)
      .where(and(eq(entryTags.userId, userId), eq(entryTags.tagId, tagId)));
    await tx.delete(tags).where(eq(tags.id, tagId));
    await recordEvents(tx, ctx, userId, [
      {
        type: 'tag.deleted',
        payload: { tagId, name: tag.name, entryIds: tagged.map((t) => t.entryId) },
      },
    ]);
  });
}

/** The user's tags with how many entries carry each, by name. */
export async function listTags(db: CoreContext['db'], userId: string) {
  return db
    .select({
      id: tags.id,
      name: tags.name,
      entryCount: sql<number>`(select count(*)::int from ${entryTags} where ${entryTags.tagId} = ${tags.id})`,
    })
    .from(tags)
    .where(eq(tags.userId, userId))
    .orderBy(asc(sql`lower(${tags.name})`));
}

/**
 * Sets exactly which tags an entry carries; the difference is recorded as tagged/untagged
 * events in one group. The entry must be one the user can see (a followed feed, or starred
 * or saved).
 */
export async function setEntryTags(
  ctx: CoreContext,
  userId: string,
  entryId: number,
  tagIds: string[],
) {
  const wanted = [...new Set(tagIds)];
  if (wanted.length > MAX_TAGS_PER_ENTRY) {
    throw new DomainError(
      'invalid',
      `An article can have up to ${String(MAX_TAGS_PER_ENTRY)} tags.`,
    );
  }
  return ctx.db.transaction(async (tx) => {
    const visible = await tx.execute(sql`
      select 1 from ${entries} e
      where e.id = ${entryId} and (
        e.feed_id in (select ${subscriptions.feedId} from ${subscriptions} where ${subscriptions.userId} = ${userId}::uuid)
        or e.id in (select entry_id from entry_user_state where user_id = ${userId}::uuid
          and (starred_at is not null or saved_at is not null)))`);
    if (visible.rows.length === 0) throw new DomainError('not_found', 'Article not found.');
    if (wanted.length > 0) {
      const owned = await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, userId), inArray(tags.id, wanted)));
      if (owned.length !== wanted.length) throw new DomainError('not_found', 'Tag not found.');
    }
    const current = (
      await tx
        .select({ tagId: entryTags.tagId })
        .from(entryTags)
        .where(and(eq(entryTags.userId, userId), eq(entryTags.entryId, entryId)))
    ).map((r) => r.tagId);
    const add = wanted.filter((t) => !current.includes(t));
    const remove = current.filter((t) => !wanted.includes(t));
    if (add.length)
      await tx.insert(entryTags).values(add.map((tagId) => ({ userId, entryId, tagId })));
    if (remove.length) {
      await tx
        .delete(entryTags)
        .where(
          and(
            eq(entryTags.userId, userId),
            eq(entryTags.entryId, entryId),
            inArray(entryTags.tagId, remove),
          ),
        );
    }
    const events: DomainEvent[] = [
      ...add.map((tagId): DomainEvent => ({ type: 'entry.tagged', payload: { entryId, tagId } })),
      ...remove.map((tagId): DomainEvent => ({
        type: 'entry.untagged',
        payload: { entryId, tagId },
      })),
    ];
    const group = await recordEvents(tx, ctx, userId, events);
    return { added: add.length, removed: remove.length, group };
  });
}
