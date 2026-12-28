/**
 * Search (Phase 7, ADR 0012): a typed search on top of any view, smart folders as views,
 * relevance order, and a typo-tolerant second try when a search with words finds nothing.
 * Everything still goes through `listEntries`, so search sees exactly what lists see.
 */
import {
  parseSearch,
  q,
  viewQuery,
  type Query,
  type SortOrder,
  type ViewState,
} from '@colophon/query-lang';
import type { CoreContext } from '../context';
import { commonWordsIn } from './common-words';
import { listSmartFolders, smartFolderSearch } from './smart-folders';
import { getUnreadCounts, listEntries, type EntryPage, type UnreadCounts } from './timeline';

const SMART = /^smart:(.+)$/;

/** Joins two filters, leaving out an "everything" side. */
function both(a: Query, b: Query): Query {
  if (a.kind === 'all') return b;
  if (b.kind === 'all') return a;
  return q.and(a, b);
}

function hasWords(query: Query): boolean {
  switch (query.kind) {
    case 'text':
      return true;
    case 'and':
    case 'or':
      return query.queries.some(hasWords);
    case 'not':
      return hasWords(query.query);
    default:
      return false;
  }
}

export interface ResolvedView {
  query: Query;
  /** The order a smart folder's saved search asks for, if any. */
  sort: SortOrder | null;
}

/**
 * The filter for a view key, including smart folders (whose saved search is loaded, scoped
 * to the reader). Other readers' smart folders are not_found.
 */
export async function resolveView(
  db: CoreContext['db'],
  userId: string,
  view: string,
  state: ViewState = 'all',
): Promise<ResolvedView> {
  const smart = SMART.exec(view);
  if (!smart?.[1]) return { query: viewQuery(view, state), sort: null };
  viewQuery(`folder:${smart[1]}`); // the same id check as every other view key
  const search = await smartFolderSearch(db, userId, smart[1]);
  const query = state === 'all' ? search.query : both(search.query, q.state(state));
  return { query, sort: search.sort };
}

export interface SearchOptions {
  view?: string;
  state?: ViewState;
  /** What the reader typed (the search language); empty means no search. */
  text?: string;
  /** Overrides the order the search or smart folder asks for. */
  order?: SortOrder;
  after?: number;
  limit: number;
}

export interface SearchPage extends EntryPage {
  /** The order actually used. */
  order: SortOrder;
  /** True when nothing matched exactly and these are titles resembling the words. */
  fuzzy: boolean;
}

/** A page of a view, narrowed by a typed search. */
export async function searchEntries(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  userId: string,
  options: SearchOptions,
): Promise<SearchPage> {
  const view = await resolveView(ctx.db, userId, options.view ?? 'all', options.state ?? 'all');
  const typed = options.text?.trim() ? parseSearch(options.text) : { query: q.all(), sort: null };
  const query = both(view.query, typed.query);
  const asked = options.order ?? typed.sort ?? view.sort ?? 'newest';
  // Relevance needs words to rank by; without any it is just newest first.
  const order: SortOrder = asked === 'relevant' && !hasWords(query) ? 'newest' : asked;
  const base = {
    query,
    order,
    limit: options.limit,
    now: ctx.clock.now(),
    commonWords: await commonWordsIn(ctx, [query]),
    ...(options.after === undefined ? {} : { after: options.after }),
  };

  const page = await listEntries(ctx.db, userId, base);
  if (page.items.length > 0 || options.after !== undefined || !hasWords(typed.query)) {
    return { ...page, order, fuzzy: false };
  }
  const close = await listEntries(ctx.db, userId, { ...base, fuzzy: true });
  return { ...close, order, fuzzy: close.items.length > 0 };
}

/** Sidebar counts, smart folders included. A smart folder whose search no longer reads counts 0. */
export async function getAllUnreadCounts(
  ctx: Pick<CoreContext, 'db' | 'clock'>,
  userId: string,
): Promise<UnreadCounts> {
  const smart: { id: string; query: Query }[] = [];
  const broken: string[] = [];
  for (const folder of await listSmartFolders(ctx.db, userId)) {
    try {
      smart.push({ id: folder.id, query: parseSearch(folder.query).query });
    } catch {
      broken.push(folder.id);
    }
  }
  const counts = await getUnreadCounts(
    ctx.db,
    userId,
    smart,
    ctx.clock.now(),
    await commonWordsIn(
      ctx,
      smart.map((f) => f.query),
    ),
  );
  for (const id of broken) counts.smart[id] = 0;
  return counts;
}
