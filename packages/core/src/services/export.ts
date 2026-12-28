/** Everything Colophon holds about one reader, for them to take away (Phase 10, ADR 0018). */
import { users } from '@colophon/db';
import { eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';

export interface AccountExport {
  exportedAt: string;
  account: {
    email: string;
    name: string | null;
    timezone: string;
    createdAt: string;
    preferences: Record<string, unknown>;
  };
  feeds: { title: string | null; url: string; folder: string | null; followedAt: string }[];
  folders: string[];
  smartFolders: { name: string; query: string }[];
  /** Articles the reader starred, saved or tagged, with where to find them. */
  articles: {
    title: string | null;
    url: string | null;
    website: string | null;
    publishedAt: string | null;
    starredAt: string | null;
    savedAt: string | null;
    tags: string[];
  }[];
}

/**
 * Article texts are left out: they belong to their websites, and the addresses lead there. What
 * the reader read is not listed either; it only exists as positions in each feed.
 */
export async function exportAccount(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  userId: string,
): Promise<AccountExport> {
  const user = await ctx.db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new DomainError('not_found', 'Account not found.');
  const iso = (column: string) =>
    sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  const [feedRows, folderRows, smartRows, articleRows] = await Promise.all([
    ctx.db.execute<AccountExport['feeds'][number]>(sql`
      select coalesce(s.custom_title, f.title) as title, f.url, d.name as folder,
        ${iso('s.created_at')} as "followedAt"
      from subscriptions s join feeds f on f.id = s.feed_id left join folders d on d.id = s.folder_id
      where s.user_id = ${userId}::uuid order by s.created_at, s.id`),
    ctx.db.execute<{ name: string }>(
      sql`select name from folders where user_id = ${userId}::uuid order by position, lower(name)`,
    ),
    ctx.db.execute<{ name: string; query: string }>(
      sql`select name, query from smart_folders where user_id = ${userId}::uuid order by position, id`,
    ),
    ctx.db.execute<AccountExport['articles'][number]>(sql`
      with tagged as (
        select t.entry_id, array_agg(g.name order by lower(g.name)) as names
        from entry_tags t join tags g on g.id = t.tag_id
        where t.user_id = ${userId}::uuid group by t.entry_id
      ), kept as (
        select entry_id, starred_at, saved_at from entry_user_state
        where user_id = ${userId}::uuid and (starred_at is not null or saved_at is not null)
      )
      select e.title, e.url, f.title as website, ${iso('e.published_at')} as "publishedAt",
        ${iso('k.starred_at')} as "starredAt", ${iso('k.saved_at')} as "savedAt",
        coalesce(t.names, '{}') as tags
      from kept k full join tagged t on t.entry_id = k.entry_id
      join entries e on e.id = coalesce(k.entry_id, t.entry_id)
      join feeds f on f.id = e.feed_id
      order by e.id desc`),
  ]);
  return {
    exportedAt: ctx.clock.now().toISOString(),
    account: {
      email: user.email,
      name: user.displayName,
      timezone: user.timezone,
      createdAt: user.createdAt.toISOString(),
      preferences: user.preferences,
    },
    feeds: feedRows.rows,
    folders: folderRows.rows.map((r) => r.name),
    smartFolders: smartRows.rows,
    articles: articleRows.rows,
  };
}
