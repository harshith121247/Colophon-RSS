import { sql, type SQL } from 'drizzle-orm';
import type { DateValue, Query } from './ast';
import { QueryError, validateQuery } from './validate';

/**
 * Text-search configurations (migration 0007): both fold accents; `colophon_en` also
 * reduces English words to their stems. An entry's vector uses `colophon_en` when it is in
 * English (or has no language) and `colophon_simple` otherwise; searches try both.
 */
export const SEARCH_CONFIGS = { english: 'colophon_en', simple: 'colophon_simple' } as const;

export interface CompileOptions {
  /** Needed for relative dates (`after:7d`); passed in, never read from a clock here. */
  now?: Date;
  /**
   * Also match titles that merely resemble the words (trigram similarity). Used for a
   * second try when a search finds nothing, so typos still turn something up.
   */
  fuzzy?: boolean;
  /**
   * Words (lower-cased, as typed) found in a large share of all articles. Matching them
   * through the word index costs more than checking the reader's own articles directly,
   * so their match is written so the index isn't used (ADR 0012). Results are the same.
   */
  commonWords?: ReadonlySet<string>;
}

/** The full-text query for one word or phrase, in both configurations. */
function tsquery(value: string): SQL {
  return sql`(phraseto_tsquery(${SEARCH_CONFIGS.english}::regconfig, ${value})
    || phraseto_tsquery(${SEARCH_CONFIGS.simple}::regconfig, ${value}))`;
}

/** `%`, `_` and `\` are pattern characters in LIKE; searched text must match literally. */
function contains(value: string): string {
  return `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The host of an entry's address, lower-cased (credentials and port dropped). */
const HOST = sql.raw(
  "lower(substring(e.url from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^@/?#]*@)?([^/:?#]+)'))",
);

/** When an entry counts as published: its own date, else when we received it. */
const WHEN = sql.raw('coalesce(e.published_at, e.ingested_at)');

function resolveDate(value: DateValue, now: Date | undefined): Date {
  if ('day' in value) return new Date(`${value.day}T00:00:00Z`);
  if (!now) throw new QueryError('Relative dates need the current time.');
  const at = new Date(now.getTime());
  const { amount, unit } = value.ago;
  switch (unit) {
    case 'h':
      at.setTime(at.getTime() - amount * 3_600_000);
      break;
    case 'd':
      at.setTime(at.getTime() - amount * 86_400_000);
      break;
    case 'w':
      at.setTime(at.getTime() - amount * 7 * 86_400_000);
      break;
    case 'm':
      at.setUTCMonth(at.getUTCMonth() - amount);
      break;
    case 'y':
      at.setUTCFullYear(at.getUTCFullYear() - amount);
      break;
  }
  return at;
}

/**
 * Table aliases the compiled condition refers to. The caller's statement must name its
 * tables exactly this way: `entries e`, the user's `subscriptions s` (left-joined; null for
 * starred/saved entries of feeds no longer followed), and `entry_user_state u` (left-joined).
 */
export const ALIASES = { entry: 'e', subscription: 's', state: 'u' } as const;

/**
 * Read state, exactly as core/read-state.ts defines it: an exception wins, otherwise the
 * watermark decides; entries of feeds no longer followed count as read.
 */
const IS_READ = sql.raw(
  'coalesce(u.read_override, s.id is null or e.id <= s.read_watermark_entry_id)',
);

/**
 * Turns a query into a parameterized SQL condition (values always bound, never spliced).
 * Every lookup is scoped to `userId`, so a query can only ever see that user's folders,
 * tags, and subscriptions.
 */
export function compileQuery(query: Query, userId: string, options: CompileOptions = {}): SQL {
  validateQuery(query);
  return compile(query, userId, options);
}

/**
 * How well an entry matches the search's words, for `sort:relevant`; null when the search
 * has no words to rank by. Words under a minus don't count.
 */
export function compileRank(query: Query): SQL | null {
  const words: string[] = [];
  const collect = (node: Query) => {
    if (node.kind === 'text') words.push(node.value);
    else if (node.kind === 'and' || node.kind === 'or') node.queries.forEach(collect);
  };
  collect(query);
  if (words.length === 0) return null;
  return sql`ts_rank_cd(e.search_vector, ${sql.join(words.map(tsquery), sql` || `)})`;
}

function compile(query: Query, userId: string, options: CompileOptions): SQL {
  switch (query.kind) {
    case 'all':
      return sql`true`;
    case 'and':
      return sql`(${sql.join(
        query.queries.map((c) => compile(c, userId, options)),
        sql` and `,
      )})`;
    case 'or':
      return sql`(${sql.join(
        query.queries.map((c) => compile(c, userId, options)),
        sql` or `,
      )})`;
    case 'not':
      return sql`not coalesce(${compile(query.query, userId, options)}, false)`;
    case 'subscription':
      return sql`s.id = ${query.subscriptionId}::uuid`;
    case 'folder':
      return sql`s.folder_id in (
        select f.id from folders f
        where f.user_id = ${userId}::uuid
          and (f.id = ${query.folderId}::uuid or f.parent_id = ${query.folderId}::uuid))`;
    case 'tag':
      return sql`exists (select 1 from entry_tags t
        where t.entry_id = e.id and t.user_id = ${userId}::uuid and t.tag_id = ${query.tagId}::uuid)`;
    case 'state':
      switch (query.state) {
        case 'read':
          return IS_READ;
        case 'unread':
          return sql`not ${IS_READ}`;
        case 'starred':
          return sql`u.starred_at is not null`;
        case 'saved':
          return sql`u.saved_at is not null`;
        case 'due':
          if (!options.now) throw new QueryError('What is due needs the current time.');
          return sql`(u.saved_at is not null and u.resurface_at <= ${options.now.toISOString()}::timestamptz)`;
      }
      break;
    case 'text': {
      // `|| ''` is the same vector, but not the indexed expression.
      const vector = options.commonWords?.has(query.value.toLowerCase())
        ? sql`(e.search_vector || ''::tsvector)`
        : sql`e.search_vector`;
      const match = sql`${vector} @@ ${tsquery(query.value)}`;
      return options.fuzzy ? sql`(${match} or ${query.value} <% coalesce(e.title, ''))` : match;
    }
    case 'feedName':
      return sql`s.id in (
        select s2.id from subscriptions s2 join feeds f2 on f2.id = s2.feed_id
        where s2.user_id = ${userId}::uuid
          and (lower(s2.custom_title) = lower(${query.name}) or lower(f2.title) = lower(${query.name})))`;
    case 'folderName':
      return sql`s.folder_id in (
        select f.id from folders f
        where f.user_id = ${userId}::uuid
          and (lower(f.name) = lower(${query.name})
            or f.parent_id in (select p.id from folders p
              where p.user_id = ${userId}::uuid and lower(p.name) = lower(${query.name}))))`;
    case 'tagName':
      return sql`exists (select 1 from entry_tags t join tags g on g.id = t.tag_id
        where t.entry_id = e.id and t.user_id = ${userId}::uuid and lower(g.name) = lower(${query.name}))`;
    case 'author':
      return sql`e.author ilike ${contains(query.value)}`;
    case 'title':
      return sql`e.title ilike ${contains(query.value)}`;
    case 'lang':
      return sql`(lower(e.lang) = ${query.value} or lower(e.lang) like ${`${query.value}-%`})`;
    case 'domain':
      return sql`(${HOST} = ${query.value} or ${HOST} like ${`%.${query.value}`})`;
    case 'date': {
      const at = resolveDate(query.value, options.now).toISOString();
      return query.field === 'after'
        ? sql`${WHEN} >= ${at}::timestamptz`
        : sql`${WHEN} < ${at}::timestamptz`;
    }
    case 'has':
      return query.what === 'enclosure'
        ? sql`exists (select 1 from entry_enclosures x where x.entry_id = e.id
            and coalesce(x.mime_type, '') not like 'image/%')`
        : sql`(coalesce(e.content_html, '') like '%<img %'
            or coalesce(e.summary_html, '') like '%<img %'
            or coalesce(e.extracted_html, '') like '%<img %'
            or exists (select 1 from entry_enclosures x where x.entry_id = e.id
              and x.mime_type like 'image/%'))`;
  }
  throw new QueryError('Unknown filter.');
}
