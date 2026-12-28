/**
 * Which search words are so common that the word index costs more than it saves (ADR 0012).
 *
 * Postgres's statistics on `entries.search_vector` list the most common lexemes and the
 * share of entries holding each. A typed word counts as common when every lexeme it reduces
 * to (in either search configuration) is held by at least COMMON_SHARE of entries; such a
 * word marks millions of matches in the index before the reader's own few are picked out,
 * while checking the reader's entries directly is cheap. Only the plan changes, never the
 * results.
 */
import { SEARCH_CONFIGS, type Query } from '@colophon/query-lang';
import { sql } from 'drizzle-orm';
import type { CoreContext } from '../context';

/** Share of all entries above which a lexeme is treated as common. */
export const COMMON_SHARE = 0.05;
/** How long the list of common lexemes is reused before asking Postgres again. */
const REFRESH_MS = 10 * 60_000;

let cache: { at: number; lexemes: string[] } | null = null;

async function commonLexemes(ctx: Pick<CoreContext, 'db' | 'clock'>): Promise<string[]> {
  const now = ctx.clock.nowMs();
  if (cache && now - cache.at < REFRESH_MS) return cache.lexemes;
  // most_common_elem_freqs ends with three summary numbers (min, max, null share); the
  // first entries line up with most_common_elems.
  const result = await ctx.db.execute<{ lexemes: string[] | null }>(sql`
    select array(
      select elem from pg_stats s,
        unnest(s.most_common_elems::text::text[], s.most_common_elem_freqs[1:array_length(s.most_common_elems::text::text[], 1)])
          as m(elem, freq)
      where s.tablename = 'entries' and s.attname = 'search_vector' and m.freq >= ${COMMON_SHARE}
    ) as lexemes`);
  cache = { at: now, lexemes: result.rows[0]?.lexemes ?? [] };
  return cache.lexemes;
}

/** Forgets the cached list (tests change the data under it). */
export function resetCommonWords(): void {
  cache = null;
}

function words(query: Query, into: Set<string>): Set<string> {
  if (query.kind === 'text') into.add(query.value.toLowerCase());
  else if (query.kind === 'and' || query.kind === 'or')
    for (const q of query.queries) words(q, into);
  else if (query.kind === 'not') words(query.query, into);
  return into;
}

/** The words of these queries that are common, as typed (lower-cased). */
export async function commonWordsIn(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  queries: Query[],
): Promise<Set<string>> {
  const typed = new Set<string>();
  for (const query of queries) words(query, typed);
  if (typed.size === 0) return new Set();
  const lexemes = await commonLexemes(ctx);
  if (lexemes.length === 0) return new Set();
  const result = await ctx.db.execute<{ word: string }>(sql`
    select v.word from unnest(${`{${[...typed].map((w) => `"${w.replace(/(["\\])/g, '\\$1')}"`).join(',')}}`}::text[]) v(word)
    cross join lateral (select tsvector_to_array(
        to_tsvector(${SEARCH_CONFIGS.english}::regconfig, v.word)
        || to_tsvector(${SEARCH_CONFIGS.simple}::regconfig, v.word)) as parts) p
    where cardinality(p.parts) > 0
      and p.parts <@ ${`{${lexemes.map((l) => `"${l.replace(/(["\\])/g, '\\$1')}"`).join(',')}}`}::text[]`);
  return new Set(result.rows.map((r) => r.word));
}
