import type { Query } from './ast';

/** Limits that keep any query cheap to compile and run, however it was built. */
export const QUERY_LIMITS = { maxDepth: 8, maxTerms: 64 } as const;

export class QueryError extends Error {
  readonly code = 'invalid_query';
  constructor(message: string) {
    super(message);
    this.name = 'QueryError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Throws QueryError when a query is too deep, too large, or names a malformed id. */
export function validateQuery(query: Query): void {
  let terms = 0;
  const visit = (node: Query, depth: number) => {
    if (depth > QUERY_LIMITS.maxDepth) throw new QueryError('This filter is nested too deeply.');
    if (++terms > QUERY_LIMITS.maxTerms) throw new QueryError('This filter has too many parts.');
    switch (node.kind) {
      case 'and':
      case 'or':
        if (node.queries.length === 0)
          throw new QueryError('An empty group matches nothing useful.');
        for (const child of node.queries) visit(child, depth + 1);
        return;
      case 'not':
        visit(node.query, depth + 1);
        return;
      case 'subscription':
        if (!UUID.test(node.subscriptionId)) throw new QueryError('Unknown feed.');
        return;
      case 'folder':
        if (!UUID.test(node.folderId)) throw new QueryError('Unknown folder.');
        return;
      case 'tag':
        if (!UUID.test(node.tagId)) throw new QueryError('Unknown tag.');
        return;
      case 'text':
      case 'author':
      case 'title':
        if (node.value.trim() === '') throw new QueryError('A search term is empty.');
        if (node.value.length > 200) throw new QueryError('A search term is too long.');
        return;
      case 'feedName':
      case 'folderName':
      case 'tagName':
        if (node.name.trim() === '') throw new QueryError('A name in this search is empty.');
        if (node.name.length > 200) throw new QueryError('A name in this search is too long.');
        return;
      case 'lang':
        if (!/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(node.value))
          throw new QueryError('Unknown language.');
        return;
      case 'domain':
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(node.value)) throw new QueryError('Unknown site.');
        return;
      case 'date':
        if (
          'day' in node.value
            ? !/^\d{4}-\d{2}-\d{2}$/.test(node.value.day)
            : node.value.ago.amount < 1
        ) {
          throw new QueryError('Unknown date.');
        }
        return;
      case 'all':
      case 'state':
      case 'has':
        return;
    }
  };
  visit(query, 0);
}
