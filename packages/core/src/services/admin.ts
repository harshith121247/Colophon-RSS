/**
 * What an admin may see and do (ADR 0018): numbers about the platform, accounts by email, and
 * feeds. Never what somebody follows or reads: only how many feeds they have. These functions
 * don't check who is asking; the API does, before calling any of them.
 */
import type { AdminFeed, AdminOverview, AdminUpdateUser, AdminUser } from '@colophon/contracts';
import { feeds, sessions, users } from '@colophon/db';
import { and, eq, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';

const RESULTS = 50;
const date = (v: string | Date | null) => (v === null ? null : new Date(v));
/** Searched text matches literally: `%`, `_` and `\` mean something to LIKE. */
const contains = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function isAdmin(db: CoreContext['db'], userId: string): Promise<boolean> {
  const user = await db.query.users.findFirst({
    columns: { isAdmin: true },
    where: eq(users.id, userId),
  });
  return user?.isAdmin === true;
}

export async function platformNumbers(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
): Promise<Pick<AdminOverview, 'accounts' | 'feeds' | 'articles' | 'databaseBytes'>> {
  const week = new Date(ctx.clock.nowMs() - 7 * 86_400_000).toISOString();
  const { rows } = await ctx.db.execute<Record<string, string>>(sql`
    select
      (select count(*) from users) as total,
      (select count(*) from users where email_verified_at is not null) as confirmed,
      (select count(*) from users where disabled_at is not null) as blocked,
      (select count(distinct user_id) from sessions where last_seen_at >= ${week}::timestamptz) as active,
      (select count(*) from feeds) as feeds,
      (select count(*) from feeds where health_state = 'active') as healthy,
      (select count(*) from feeds where health_state = 'degraded') as degraded,
      (select count(*) from feeds where health_state = 'dead') as dead,
      -- An estimate: counting every article would read the whole table.
      (select greatest(reltuples, 0)::bigint from pg_class where oid = 'entries'::regclass) as articles,
      pg_database_size(current_database()) as bytes`);
  const n = (key: string) => Number(rows[0]?.[key] ?? 0);
  return {
    accounts: {
      total: n('total'),
      confirmed: n('confirmed'),
      activeThisWeek: n('active'),
      blocked: n('blocked'),
    },
    feeds: {
      total: n('feeds'),
      active: n('healthy'),
      degraded: n('degraded'),
      dead: n('dead'),
    },
    articles: n('articles'),
    databaseBytes: n('bytes'),
  };
}

interface UserRow extends Record<string, unknown> {
  id: string;
  email: string;
  createdAt: string | Date;
  confirmed: boolean;
  lastSeenAt: string | Date | null;
  feeds: number;
  isAdmin: boolean;
  blockedAt: string | Date | null;
  maxSubscriptions: number | null;
  aiTokensPerMonth: number | null;
}

async function readUsers(db: CoreContext['db'], where: ReturnType<typeof sql>) {
  const { rows } = await db.execute<UserRow>(sql`
    select u.id, u.email, u.created_at as "createdAt", u.email_verified_at is not null as confirmed,
      (select max(last_seen_at) from sessions s where s.user_id = u.id) as "lastSeenAt",
      (select count(*)::int from subscriptions b where b.user_id = u.id) as feeds,
      u.is_admin as "isAdmin", u.disabled_at as "blockedAt",
      u.max_subscriptions as "maxSubscriptions", u.ai_tokens_per_month as "aiTokensPerMonth"
    from users u where ${where}
    order by u.created_at desc, u.id limit ${RESULTS}`);
  return rows.map((r): AdminUser => ({
    ...r,
    createdAt: new Date(r.createdAt),
    lastSeenAt: date(r.lastSeenAt),
    blockedAt: date(r.blockedAt),
  }));
}

/** The newest accounts, or those whose email contains the text. */
export const findUsers = (db: CoreContext['db'], text: string): Promise<AdminUser[]> =>
  readUsers(db, text === '' ? sql`true` : sql`u.email ilike ${contains(text)}`);

/** Blocks or unblocks an account, or sets its personal limits. */
export async function updateUserAsAdmin(
  ctx: CoreContext,
  adminId: string,
  userId: string,
  change: AdminUpdateUser,
): Promise<AdminUser> {
  await ctx.db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!user) throw new DomainError('not_found', 'Account not found.');
    if (change.blocked && (user.isAdmin || userId === adminId))
      throw new DomainError('invalid', 'An admin can’t be blocked.');
    const now = ctx.clock.now();
    await tx
      .update(users)
      .set({
        ...(change.blocked === undefined
          ? {}
          : { disabledAt: change.blocked ? (user.disabledAt ?? now) : null }),
        ...(change.maxSubscriptions === undefined
          ? {}
          : { maxSubscriptions: change.maxSubscriptions }),
        ...(change.aiTokensPerMonth === undefined
          ? {}
          : { aiTokensPerMonth: change.aiTokensPerMonth }),
        updatedAt: now,
      })
      .where(eq(users.id, userId));
    // Blocked means now, on every device.
    if (change.blocked) await tx.delete(sessions).where(eq(sessions.userId, userId));
  });
  const [updated] = await readUsers(ctx.db, sql`u.id = ${userId}::uuid`);
  if (!updated) throw new DomainError('not_found', 'Account not found.');
  return updated;
}

type FeedRow = Omit<AdminFeed, 'id' | 'lastSuccessAt'> & {
  id: string;
  lastSuccessAt: string | Date | null;
};

/** Feeds in trouble, the most followed first; or any feed whose name or address matches. */
export async function findFeeds(db: CoreContext['db'], text: string): Promise<AdminFeed[]> {
  const where =
    text === ''
      ? sql`f.health_state <> 'active'`
      : sql`(f.title ilike ${contains(text)} or f.url ilike ${contains(text)})`;
  const { rows } = await db.execute<FeedRow>(sql`
    select f.id, f.title, f.url, f.health_state as health, f.consecutive_failures as failures,
      f.last_error_class as "lastErrorClass", f.last_success_at as "lastSuccessAt",
      (select count(*)::int from subscriptions s where s.feed_id = f.id) as followers
    from feeds f where f.merged_into_feed_id is null and ${where}
    order by followers desc, f.id desc limit ${RESULTS}`);
  return rows.map((r) => ({ ...r, id: Number(r.id), lastSuccessAt: date(r.lastSuccessAt) }));
}

/** Fetches a feed again now, or ends fetching it for everybody. */
export async function updateFeedAsAdmin(
  ctx: CoreContext,
  feedId: number,
  action: 'retry' | 'stop',
): Promise<void> {
  const now = ctx.clock.now();
  const changed = await ctx.db
    .update(feeds)
    .set(
      action === 'retry'
        ? {
            healthState: 'active',
            consecutiveFailures: 0,
            lastErrorClass: null,
            nextFetchAt: now,
            updatedAt: now,
          }
        : { healthState: 'dead', updatedAt: now },
    )
    .where(and(eq(feeds.id, feedId), sql`${feeds.mergedIntoFeedId} is null`))
    .returning({ id: feeds.id });
  if (changed.length === 0) throw new DomainError('not_found', 'Feed not found.');
}
