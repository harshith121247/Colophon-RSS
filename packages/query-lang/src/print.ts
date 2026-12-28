/**
 * Writes a search back as text, in a standard form (lower-case filter names, quotes only
 * where needed). Parsing the result gives the same tree, so a saved smart folder reads the
 * same however the reader typed it.
 */
import type { DateValue, Query, Search } from './ast';
import { FIELDS } from './parse';
import { QueryError } from './validate';

const FIELD_NAMES: ReadonlySet<string> = new Set(FIELDS);

const BARE = /^[^\s()"\\]+$/;
/** Free-text words may hold backslashes; only field values treat them as escapes. */
const BARE_WORD = /^[^\s()"]+$/;

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Field values go bare when the lexer would read them back as one value. */
function fieldValue(value: string): string {
  return BARE.test(value) ? value : quote(value);
}

/**
 * Whether the lexer reads `value` back as this same free-text word: no spaces, brackets or
 * quotes, not a keyword, not a leading minus, and no `name:` that it would take for a filter.
 */
function readsAsWord(value: string): boolean {
  if (!BARE_WORD.test(value) || value === 'OR' || value === 'AND' || /^-[^-\s)]/.test(value))
    return false;
  const colon = value.indexOf(':');
  if (colon <= 0) return true;
  const prefix = value.slice(0, colon);
  return !/^[a-z]+$/i.test(prefix) || value[colon + 1] === '/'
    ? !FIELD_NAMES.has(prefix.toLowerCase())
    : false;
}

function word(value: string): string {
  return readsAsWord(value) ? value : quote(value);
}

function date(value: DateValue): string {
  return 'day' in value ? value.day : `${String(value.ago.amount)}${value.ago.unit}`;
}

function print(query: Query, parent: 'and' | 'or' | 'not' | null): string {
  switch (query.kind) {
    case 'all':
      if (parent !== null)
        throw new QueryError('An “everything” filter can’t be written inside a search.');
      return '';
    case 'and': {
      const text = query.queries.map((c) => print(c, 'and')).join(' ');
      return parent === 'and' || parent === 'not' ? `(${text})` : text;
    }
    case 'or': {
      const text = query.queries.map((c) => print(c, 'or')).join(' OR ');
      return parent === null ? text : `(${text})`;
    }
    case 'not': {
      const inner = print(query.query, 'not');
      // "--x" would read back as the word "--x", so a double negation keeps its brackets.
      return query.query.kind === 'not' ? `-(${inner})` : `-${inner}`;
    }
    case 'text':
      return query.phrase ? quote(query.value) : word(query.value);
    case 'state':
      return `is:${query.state}`;
    case 'has':
      return `has:${query.what}`;
    case 'feedName':
      return `feed:${fieldValue(query.name)}`;
    case 'folderName':
      return `folder:${fieldValue(query.name)}`;
    case 'tagName':
      return `tag:${fieldValue(query.name)}`;
    case 'author':
      return `author:${fieldValue(query.value)}`;
    case 'title':
      return `title:${fieldValue(query.value)}`;
    case 'lang':
      return `lang:${query.value}`;
    case 'domain':
      return `domain:${query.value}`;
    case 'date':
      return `${query.field}:${date(query.value)}`;
    case 'subscription':
    case 'folder':
    case 'tag':
      throw new QueryError('Filters chosen by id can’t be written as text.');
  }
}

/** The standard text of a search. */
export function printSearch(search: Search): string {
  const body = print(search.query, null);
  const sort = search.sort ? `sort:${search.sort}` : '';
  return [body, sort].filter((part) => part !== '').join(' ');
}
