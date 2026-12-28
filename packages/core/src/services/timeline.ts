/**
 * The article list (hook 4): every list of entries a user sees goes through `listEntries`,
 * filtered by a query-lang query (hook 5). Editions (v1.x) will hold entries back here, in
 * `deliveryGate`, until their folder's delivery time.
 */
import { compileQuery, compileRank, q, type Query } from '@colophon/query-lang';
import type { EntryRemovalReport, ExtractionStatus } from '@colophon/db';
import { sql, type SQL } from 'drizzle-orm';
import { PAGE_IMAGE_TYPE } from '../content/content';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';

export interface EntryListItem {
  id: number;
  title: string | null;
  url: string | null;
  author: string | null;
  publishedAt: Date | null;
  ingestedAt: Date;
  wordCount: number | null;
  /** Plain-text opening of the article, for list previews. */
  excerpt: string;
  /** The article's first picture, through our own signed image proxy. */
  image: string | null;
  /** Else the picture the feed attached: an outside address, which the API signs. */
  attachedImage: string | null;
  feed: { id: number; subscriptionId: string | null; title: string | null; siteUrl: string | null };
  read: boolean;
  starred: boolean;
  saved: boolean;
  /** A saved article: when it comes back for another look, and how often it has. */
  backAt: Date | null;
  timesBack: number;
}

export interface ListOptions {
  query?: Query;
  /**
   * `relevant` orders by how well entries match the query's words (ties newest first); a
   * query without words falls back to newest.
   */
  order?: 'newest' | 'oldest' | 'relevant';
  /**
   * Keyset cursor: the last entry id of the previous page. For `relevant` it is instead the
   * number of results already shown.
   */
  after?: number;
  limit: number;
  /** The current time, for relative dates in the query (`after:7d`). */
  now?: Date;
  /** Also match titles resembling the words (the second try of a search). */
  fuzzy?: boolean;
  /** Words to keep off the word index (see common-words.ts). */
  commonWords?: ReadonlySet<string>;
}

/** Results reachable by paging in relevance order. */
export const MAX_RELEVANT_RESULTS = 1000;

/**
 * How closely a title must resemble a word on the second, typo-tolerant try (pg_trgm word
 * similarity, 0–1). Postgres's default, 0.6, misses one dropped letter in a seven-letter
 * word ("editon" scores 0.57 against "edition"); the second try only runs when nothing
 * matched exactly, so it can afford to be looser.
 */
export const FUZZY_THRESHOLD = 0.45;

export interface EntryPage {
  items: EntryListItem[];
  /** Pass as `after` for the next page; null when this is the last page. */
  nextCursor: number | null;
}

const EXCERPT_CHARS = 280;

/** What a reader may see: the feeds they follow, and the entries they starred or saved. */
interface Visibility {
  feedIds: number[];
  flaggedIds: number[];
}

/**
 * Loaded once per request and passed to Postgres as plain lists (ADR 0012). With a list,
 * the planner can combine the feed index with the search index and read only the reader's
 * own matches; with a subquery it read every match from every reader first (360 ms against
 * 4 ms for a mid-frequency word on 500,000 articles).
 */
async function loadVisibility(db: CoreContext['db'], userId: string): Promise<Visibility> {
  const result = await db.execute<{
    feeds: (string | number)[] | null;
    flagged: (string | number)[] | null;
  }>(sql`
    select
      (select array_agg(feed_id) from subscriptions where user_id = ${userId}::uuid) as feeds,
      (select array_agg(entry_id) from entry_user_state
        where user_id = ${userId}::uuid and (starred_at is not null or saved_at is not null)) as flagged`);
  const row = result.rows[0];
  return {
    feedIds: (row?.feeds ?? []).map(Number),
    flaggedIds: (row?.flagged ?? []).map(Number),
  };
}

/** A list of ids as one bound array parameter (never spliced into the SQL text). */
const ids = (values: number[]) => `{${values.map((v) => String(Math.trunc(v))).join(',')}}`;

/**
 * Entries the user may see: those of feeds they follow, plus entries they starred or saved
 * from feeds they no longer follow. Only cleaned entries (sanitizer_version > 0) ever appear
 * (ADR 0010).
 */
function visibleEntries(v: Visibility): SQL {
  return sql`e.sanitizer_version > 0 and (
    e.feed_id = any(${ids(v.feedIds)}::bigint[]) or e.id = any(${ids(v.flaggedIds)}::bigint[]))`;
}

/**
 * Editions (v1.x) hold a folder's entries until its delivery time. Until then every
 * folder's `delivery_schedule` is null and nothing is held, but the gate already sits in
 * the one place all lists pass through.
 */
function deliveryGate(): SQL {
  return sql`true`;
}

/** Two lines need only the start of an article; stripping tags from all of a long one is slow. */
const EXCERPT_SOURCE_CHARS = 4000;

/** Stored HTML is already sanitized, so its pictures all point at our proxy (ADR 0010). */
const FIRST_IMAGE = '<img[^>]* src="(/api/img/[^"]+)"';

/** Where an article's picture can be, best first. Expects the entry as `e`. */
export const ENTRY_IMAGE = sql`
  coalesce(substring(e.content_html from ${FIRST_IMAGE}), substring(e.summary_html from ${FIRST_IMAGE}),
    substring(e.extracted_html from ${FIRST_IMAGE})) as image,
  (select x.url from entry_enclosures x where x.entry_id = e.id and x.mime_type like 'image/%'
    order by x.mime_type = ${PAGE_IMAGE_TYPE}, x.id limit 1) as "attachedImage"`;

const SELECT_ITEM = sql`
  e.id, e.title, e.url, e.author, e.published_at as "publishedAt", e.ingested_at as "ingestedAt",
  e.word_count as "wordCount",
  left(btrim(regexp_replace(regexp_replace(left(coalesce(e.summary_html, e.content_html, ''), ${EXCERPT_SOURCE_CHARS}), '<[^>]*(>|$)', ' ', 'g'),
    '\\s+', ' ', 'g')), ${EXCERPT_CHARS}) as excerpt,
  ${ENTRY_IMAGE},
  f.id as "feedId", s.id as "subscriptionId", coalesce(s.custom_title, f.title) as "feedTitle",
  f.site_url as "siteUrl",
  coalesce(u.read_override, s.id is null or e.id <= s.read_watermark_entry_id) as read,
  u.starred_at is not null as starred,
  u.saved_at is not null as saved, u.resurface_at as "backAt",
  coalesce(u.resurface_count, 0) as "timesBack"`;

const FROM = (userId: string) => sql`
  from entries e
  join feeds f on f.id = e.feed_id
  left join subscriptions s on s.feed_id = e.feed_id and s.user_id = ${userId}::uuid
  left join entry_user_state u on u.entry_id = e.id and u.user_id = ${userId}::uuid`;

/**
 * The ids of a reader's unread entries, found from the small end (ADR 0012): entries past
 * each subscription's watermark (an index range per feed) not marked read, plus entries at
 * or below it marked unread. The same rule as IS_READ in query-lang.
 */
function unreadIds(userId: string): SQL {
  return sql`(
    select e.id from subscriptions s
    join entries e on e.feed_id = s.feed_id and e.id > s.read_watermark_entry_id and e.sanitizer_version > 0
    where s.user_id = ${userId}::uuid and ${deliveryGate()}
      and not exists (select 1 from entry_user_state u
        where u.user_id = s.user_id and u.entry_id = e.id and u.read_override)
    union all
    select e.id from entry_user_state u
    join entries e on e.id = u.entry_id and e.sanitizer_version > 0
    join subscriptions s on s.feed_id = e.feed_id and s.user_id = u.user_id
    where u.user_id = ${userId}::uuid and u.read_override = false
      and e.id <= s.read_watermark_entry_id and ${deliveryGate()})`;
}

/**
 * The reader's unread entry ids, fetched first and passed back as a list: Postgres then knows
 * exactly how few there are and looks them up by id, rather than guessing and picking a plan
 * built for many.
 */
async function loadUnreadIds(db: CoreContext['db'], userId: string): Promise<number[]> {
  const result = await db.execute<{ id: string | number }>(
    sql`select id from ${unreadIds(userId)} x`,
  );
  return result.rows.map((r) => Number(r.id));
}

/** Whether every match of the query must be unread (then lists start from unread entries). */
function requiresUnread(query: Query): boolean {
  if (query.kind === 'state') return query.state === 'unread';
  if (query.kind === 'and') return query.queries.some(requiresUnread);
  if (query.kind === 'or') return query.queries.length > 0 && query.queries.every(requiresUnread);
  return false;
}

// Extends Record so it satisfies db.execute's row constraint.
interface Row extends Record<string, unknown> {
  id: string;
  title: string | null;
  url: string | null;
  author: string | null;
  publishedAt: string | Date | null;
  ingestedAt: string | Date;
  wordCount: number | null;
  excerpt: string | null;
  image: string | null;
  attachedImage: string | null;
  feedId: string;
  subscriptionId: string | null;
  feedTitle: string | null;
  siteUrl: string | null;
  read: boolean;
  starred: boolean;
  saved: boolean;
  backAt: string | Date | null;
  timesBack: number;
}

const toDate = (v: string | Date) => (v instanceof Date ? v : new Date(v));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };

/** Cleaned HTML escapes only these five; one cut in half at the end is dropped. */
const plainText = (html: string) =>
  html
    .replace(/&[a-z]{0,4}$/, '')
    .replace(/&(amp|lt|gt|quot|nbsp);/g, (_, name: string) => ENTITIES[name] ?? '');

function toItem(r: Row): EntryListItem {
  return {
    id: Number(r.id),
    title: r.title,
    url: r.url,
    author: r.author,
    publishedAt: r.publishedAt === null ? null : toDate(r.publishedAt),
    ingestedAt: toDate(r.ingestedAt),
    wordCount: r.wordCount,
    excerpt: plainText(r.excerpt ?? ''),
    image: r.image,
    attachedImage: r.attachedImage,
    feed: {
      id: Number(r.feedId),
      subscriptionId: r.subscriptionId,
      title: r.feedTitle,
      siteUrl: r.siteUrl,
    },
    read: r.read,
    starred: r.starred,
    saved: r.saved,
    backAt: r.backAt === null ? null : toDate(r.backAt),
    timesBack: r.timesBack,
  };
}

/** One page of the user's entries, newest (or oldest) first by arrival. */
export async function listEntries(
  db: CoreContext['db'],
  userId: string,
  options: ListOptions,
): Promise<EntryPage> {
  const query = options.query ?? q.all();
  const limit = Math.min(Math.max(options.limit, 1), 200);
  const filter = compileQuery(query, userId, {
    ...(options.now ? { now: options.now } : {}),
    ...(options.fuzzy ? { fuzzy: true } : {}),
    ...(options.commonWords ? { commonWords: options.commonWords } : {}),
  });
  const rank = options.order === 'relevant' ? compileRank(query) : null;
  // Unread-only lists start from the reader's unread entries, a far smaller set than the
  // matches of a common word or date across everything they follow.
  const visible = requiresUnread(query)
    ? sql`e.id = any(${ids(await loadUnreadIds(db, userId))}::bigint[])`
    : visibleEntries(await loadVisibility(db, userId));
  const source = FROM(userId);
  // The looser threshold lives only for this statement's transaction.
  const run = (statement: SQL) =>
    options.fuzzy
      ? db.transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('pg_trgm.word_similarity_threshold', ${String(FUZZY_THRESHOLD)}, true)`,
          );
          return tx.execute<Row>(statement);
        })
      : db.execute<Row>(statement);

  if (rank) {
    const offset = Math.max(options.after ?? 0, 0);
    if (offset >= MAX_RELEVANT_RESULTS) return { items: [], nextCursor: null };
    const take = Math.min(limit, MAX_RELEVANT_RESULTS - offset);
    const result = await run(sql`
      select ${SELECT_ITEM}
      ${source}
      where ${visible} and ${deliveryGate()} and ${filter}
      order by ${rank} desc, e.id desc
      limit ${take + 1} offset ${offset}`);
    const rows = result.rows.slice(0, take).map(toItem);
    const more = result.rows.length > take && offset + take < MAX_RELEVANT_RESULTS;
    return { items: rows, nextCursor: more ? offset + take : null };
  }

  const newest = options.order !== 'oldest';
  const cursor =
    options.after === undefined
      ? sql`true`
      : newest
        ? sql`e.id < ${options.after}`
        : sql`e.id > ${options.after}`;
  const result = await run(sql`
    select ${SELECT_ITEM}
    ${source}
    where ${visible}
      and ${deliveryGate()}
      and ${filter}
      and ${cursor}
    order by e.id ${newest ? sql`desc` : sql`asc`}
    limit ${limit + 1}`);
  const rows = result.rows.slice(0, limit).map(toItem);
  const hasMore = result.rows.length > limit;
  return { items: rows, nextCursor: hasMore ? (rows.at(-1)?.id ?? null) : null };
}

/** The newest visible entry matching a query: the "up to" point for mark-all-read. */
export async function newestEntryId(
  db: CoreContext['db'],
  userId: string,
  query: Query,
  now?: Date,
): Promise<number> {
  const result = await db.execute<{ id: string | null }>(sql`
    select max(e.id) as id
    ${FROM(userId)}
    where ${visibleEntries(await loadVisibility(db, userId))} and ${deliveryGate()}
      and ${compileQuery(query, userId, now ? { now } : {})}`);
  return Number(result.rows[0]?.id ?? 0);
}

export interface EntryDetail extends EntryListItem {
  /** Sanitized feed content (or summary when the feed sends only that). */
  contentHtml: string | null;
  /** Sanitized full article, when it was fetched (teaser feeds, ADR 0010). */
  extractedHtml: string | null;
  extractionStatus: ExtractionStatus | null;
  removalReport: EntryRemovalReport | null;
  lang: string | null;
  tags: { id: string; name: string }[];
}

/** One entry with its full content. Entries the user can't see are not_found. */
export async function getEntry(
  db: CoreContext['db'],
  userId: string,
  entryId: number,
  /** Feeds shown to everybody (ADR 0016), readable without following them. */
  openFeeds: number[] = [],
): Promise<EntryDetail> {
  const result = await db.execute<
    Row & {
      contentHtml: string | null;
      extractedHtml: string | null;
      extractionStatus: ExtractionStatus | null;
      removalReport: EntryRemovalReport | null;
      lang: string | null;
      readOverride: boolean | null;
      tags: { id: string; name: string }[] | null;
    }
  >(sql`
    select ${SELECT_ITEM},
      coalesce(e.content_html, e.summary_html) as "contentHtml",
      e.extracted_html as "extractedHtml", e.extraction_status as "extractionStatus",
      e.removal_report as "removalReport", e.lang, u.read_override as "readOverride",
      (select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name) order by lower(t.name)), '[]'::json)
        from entry_tags et join tags t on t.id = et.tag_id
        where et.entry_id = e.id and et.user_id = ${userId}::uuid) as tags
    ${FROM(userId)}
    where e.id = ${entryId} and ${deliveryGate()}
      and (${visibleEntries(await loadVisibility(db, userId))}
        or (e.sanitizer_version > 0 and e.feed_id = any(${ids(openFeeds)}::bigint[])))`);
  const row = result.rows[0];
  if (!row) throw new DomainError('not_found', 'Article not found.');
  // Met while exploring: unread until it is opened, though nobody follows its feed here.
  const exploring = row.subscriptionId === null && openFeeds.includes(Number(row.feedId));
  return {
    ...toItem(row),
    ...(exploring ? { read: row.readOverride === true } : {}),
    contentHtml: row.contentHtml,
    extractedHtml: row.extractedHtml,
    extractionStatus: row.extractionStatus,
    removalReport: row.removalReport,
    lang: row.lang,
    tags: row.tags ?? [],
  };
}

/** Articles per website considered for Explore, and the oldest it shows. */
const EXPLORE_PER_FEED = 12;
const EXPLORE_DAYS = 30;

/**
 * Articles from feeds the reader doesn't follow, of the given ones, that they haven't opened
 * or kept. Every website's newest comes first, then every website's second, so a busy news
 * site can't crowd out a weekly blog. One page: it is for browsing, not for finishing.
 */
export async function exploreEntries(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  userId: string,
  options: { feedIds: number[]; limit: number },
): Promise<EntryListItem[]> {
  const since = new Date(ctx.clock.nowMs() - EXPLORE_DAYS * 86_400_000).toISOString();
  const result = await ctx.db.execute<Row>(sql`
    with candidate as (
      select x.id, x.at, row_number() over (partition by f.id order by x.id desc) as turn
      from unnest(${ids(options.feedIds)}::bigint[]) as f(id)
      cross join lateral (
        select id, coalesce(published_at, ingested_at) as at from entries
        where feed_id = f.id and sanitizer_version > 0
        order by id desc limit ${EXPLORE_PER_FEED}
      ) x
      where x.at > ${since}::timestamptz
        and not exists (select 1 from subscriptions s
          where s.feed_id = f.id and s.user_id = ${userId}::uuid)
        and not exists (select 1 from entry_user_state st
          where st.entry_id = x.id and st.user_id = ${userId}::uuid
            and (st.read_override or st.starred_at is not null or st.saved_at is not null))
    ), chosen as (
      select * from candidate order by turn, at desc limit ${options.limit}
    )
    select ${SELECT_ITEM}
    ${FROM(userId)}
    join chosen c on c.id = e.id
    order by c.turn, c.at desc`);
  const seen = new Set<string>();
  return result.rows.map(toItem).flatMap((item) => {
    // Two feeds of one newspaper often carry the same story.
    const key = item.url ?? `${String(item.feed.id)} ${item.title ?? ''}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...item, read: false }];
  });
}

/** Smart folder counts stop here; the sidebar shows "999+". */
export const SMART_COUNT_CAP = 1000;

export interface UnreadCounts {
  /** Unread entries per subscription id (subscriptions with none are left out). */
  subscriptions: Record<string, number>;
  /** Per folder, including its child folders' subscriptions. */
  folders: Record<string, number>;
  /** Unread per smart folder, capped at SMART_COUNT_CAP. */
  smart: Record<string, number>;
  total: number;
  starred: number;
  saved: number;
  /** Saved articles that are back for another look; 0 without `now`. */
  due: number;
}

/**
 * Unread counts for the sidebar, in one query. Counts only cleaned entries, so they always
 * agree with what the lists show.
 */
export async function getUnreadCounts(
  db: CoreContext['db'],
  userId: string,
  smart: { id: string; query: Query }[] = [],
  now?: Date,
  commonWords?: ReadonlySet<string>,
): Promise<UnreadCounts> {
  // Per subscription: entries past the watermark (an index range, usually a handful) not
  // marked read, plus entries at or below it marked unread. The same rule as the lists.
  const result = await db.execute<{
    subscriptionId: string;
    folderId: string | null;
    parentId: string | null;
    n: string;
  }>(sql`
    select s.id as "subscriptionId", s.folder_id as "folderId", fo.parent_id as "parentId",
      (select count(*) from entries e
        where e.feed_id = s.feed_id and e.id > s.read_watermark_entry_id and e.sanitizer_version > 0
          and ${deliveryGate()}
          and not exists (select 1 from entry_user_state u
            where u.user_id = s.user_id and u.entry_id = e.id and u.read_override))
      + (select count(*) from entry_user_state u join entries e on e.id = u.entry_id
        where u.user_id = s.user_id and u.read_override = false
          and e.feed_id = s.feed_id and e.id <= s.read_watermark_entry_id and e.sanitizer_version > 0
          and ${deliveryGate()}) as n
    from subscriptions s
    left join folders fo on fo.id = s.folder_id
    where s.user_id = ${userId}::uuid`);
  const counts: UnreadCounts = {
    subscriptions: {},
    folders: {},
    smart: {},
    total: 0,
    starred: 0,
    saved: 0,
    due: 0,
  };
  for (const row of result.rows) {
    const n = Number(row.n);
    if (n === 0) continue;
    counts.subscriptions[row.subscriptionId] = n;
    counts.total += n;
    for (const folder of [row.folderId, row.parentId]) {
      if (folder) counts.folders[folder] = (counts.folders[folder] ?? 0) + n;
    }
  }
  const flags = await db.execute<{ starred: string; saved: string; due: string }>(sql`
    select count(*) filter (where u.starred_at is not null) as starred,
           count(*) filter (where u.saved_at is not null) as saved,
           count(*) filter (where u.saved_at is not null
             and u.resurface_at <= ${now?.toISOString() ?? null}::timestamptz) as due
    from entry_user_state u join entries e on e.id = u.entry_id and e.sanitizer_version > 0
    where u.user_id = ${userId}::uuid`);
  counts.starred = Number(flags.rows[0]?.starred ?? 0);
  counts.saved = Number(flags.rows[0]?.saved ?? 0);
  counts.due = Number(flags.rows[0]?.due ?? 0);

  // Every smart folder in one round trip, each counting only within the reader's unread
  // entries (fetched once, shared by all), and stopping at the cap.
  if (smart.length > 0) {
    const unread = ids(await loadUnreadIds(db, userId));
    const options = { ...(now ? { now } : {}), ...(commonWords ? { commonWords } : {}) };
    const parts = smart.map(
      (folder) => sql`select ${folder.id}::text as id, (select count(*) from (
        select 1 ${FROM(userId)}
        where e.id = any(${unread}::bigint[]) and ${compileQuery(folder.query, userId, options)}
        limit ${SMART_COUNT_CAP}) capped) as n`,
    );
    const rows = await db.execute<{ id: string; n: string }>(sql.join(parts, sql` union all `));
    for (const row of rows.rows) counts.smart[row.id] = Number(row.n);
  }
  return counts;
}
