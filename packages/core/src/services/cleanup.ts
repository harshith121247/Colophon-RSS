/**
 * Keeping the database from growing forever (ADR 0018). Runs nightly. Everything here can be
 * run again at any time, and works in small steps so nobody has to wait for a big delete.
 */
import { sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { purgeExpiredSessions } from './auth';

const DAY_MS = 86_400_000;

export interface Retention {
  /** Articles older than this go, unless somebody kept them. */
  articleDays: number;
  /** Every fetch attempt. */
  fetchLogDays: number;
  /** What readers did: undo needs a day of it, the reading numbers 90 days. */
  eventDays: number;
}

/** The newest articles of every feed stay, however old: a quiet blog must not end up empty. */
export const KEEP_PER_FEED = 30;
/** An account nobody confirmed is no account; its email address isn't ours to keep. */
export const UNCONFIRMED_DAYS = 7;
const STEP = 2000;

export interface CleanUpResult {
  articles: number;
  partitions: number;
  notes: number;
  accounts: number;
  sessions: number;
}

/**
 * Deletes old articles that nobody starred, saved or tagged. Articles without a real date stay:
 * they can't be recognized as old when a feed lists them again (see `ingestFeedDocument`).
 */
async function deleteOldArticles(ctx: Pick<CoreContext, 'db'>, before: string): Promise<number> {
  let total = 0;
  for (;;) {
    const result = await ctx.db.execute(sql`
      delete from entries where id in (
        select e.id from entries e
        where e.ingested_at < ${before}::timestamptz and e.published_at < ${before}::timestamptz
          and not e.published_at_estimated
          and not exists (select 1 from entry_user_state u where u.entry_id = e.id
            and (u.starred_at is not null or u.saved_at is not null))
          and not exists (select 1 from entry_tags t where t.entry_id = e.id)
          and e.id < (select min(k.id) from (
            select id from entries where feed_id = e.feed_id order by id desc limit ${KEEP_PER_FEED}) k)
        limit ${STEP})`);
    const deleted = result.rowCount ?? 0;
    total += deleted;
    if (deleted < STEP) return total;
  }
}

/** Makes the coming months' partitions and drops whole months past their time. */
async function rollPartitions(
  ctx: Pick<CoreContext, 'db'>,
  parent: 'fetch_log' | 'user_events',
  before: Date,
): Promise<number> {
  const time = sql.identifier(parent === 'fetch_log' ? 'fetched_at' : 'occurred_at');
  // Rows land in the default partition only when a month's own one was missing.
  await ctx.db.execute(sql`
    delete from ${sql.identifier(`${parent}_default`)} where ${time} < ${before.toISOString()}::timestamptz`);
  await ctx.db.execute(sql`select ensure_monthly_partitions(${parent}::regclass, 2)`);
  const { rows } = await ctx.db.execute<{ name: string }>(sql`
    select c.relname as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
    where i.inhparent = ${parent}::regclass`);
  let dropped = 0;
  for (const { name } of rows) {
    const month = /_y(\d{4})m(\d{2})$/.exec(name);
    if (!month) continue; // The default partition stays.
    const end = Date.UTC(Number(month[1]), Number(month[2]), 1);
    if (end > before.getTime()) continue;
    await ctx.db.execute(sql`drop table ${sql.identifier(name)}`);
    dropped += 1;
  }
  return dropped;
}

export async function cleanUp(ctx: CoreContext, keep: Retention): Promise<CleanUpResult> {
  const now = ctx.clock.nowMs();
  const ago = (days: number) => new Date(now - days * DAY_MS);
  const articles = await deleteOldArticles(ctx, ago(keep.articleDays).toISOString());
  // Work long done, and links in emails that no longer open anything.
  const notes = await ctx.db.execute(
    sql`delete from outbox where processed_at < ${ago(7).toISOString()}::timestamptz`,
  );
  await ctx.db.execute(
    sql`delete from auth_tokens where expires_at < ${ago(7).toISOString()}::timestamptz`,
  );
  const accounts = await ctx.db.execute(sql`
    delete from users where email_verified_at is null and not is_admin
      and created_at < ${ago(UNCONFIRMED_DAYS).toISOString()}::timestamptz`);
  const sessions = await purgeExpiredSessions(ctx);
  const partitions =
    (await rollPartitions(ctx, 'fetch_log', ago(keep.fetchLogDays))) +
    (await rollPartitions(ctx, 'user_events', ago(keep.eventDays)));
  return {
    articles,
    partitions,
    notes: notes.rowCount ?? 0,
    accounts: accounts.rowCount ?? 0,
    sessions,
  };
}
