import { q, type Query } from './ast';
import { QueryError } from './validate';

/**
 * A view is a named list in the reader: `all`, `starred`, `saved`, `due`, or one subscription,
 * folder, tag or smart folder (`subscription:<uuid>` and so on). Lists, "mark all read" and
 * "since you last looked" markers all name views the same way.
 */
export type ViewKey = string;

/** Matches every view key, including smart folders (whose queries arrive in Phase 7). */
export const VIEW_KEY_PATTERN =
  /^(?:all|starred|saved|due|(?:subscription|folder|tag|smart):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function isViewKey(value: string): boolean {
  return VIEW_KEY_PATTERN.test(value);
}

/** Read-state filter on top of a view. */
export type ViewState = 'all' | 'unread' | 'read';

/**
 * The query for a view, optionally narrowed to unread or read entries. Smart folders are
 * resolved by their owner (core loads the stored query), so they are refused here.
 */
export function viewQuery(view: ViewKey, state: ViewState = 'all'): Query {
  if (!isViewKey(view)) throw new QueryError('Unknown view.');
  const [kind, id = ''] = view.split(':');
  let base: Query;
  switch (kind) {
    case 'all':
      base = q.all();
      break;
    case 'starred':
      base = q.state('starred');
      break;
    case 'saved':
      base = q.state('saved');
      break;
    case 'due':
      base = q.state('due');
      break;
    case 'subscription':
      base = q.subscription(id);
      break;
    case 'folder':
      base = q.folder(id);
      break;
    case 'tag':
      base = q.tag(id);
      break;
    default:
      throw new QueryError('Smart folders are not available yet.');
  }
  return state === 'all' ? base : q.and(base, q.state(state));
}
