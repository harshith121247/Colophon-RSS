/**
 * The search language (GRAMMAR.md): a hand-written lexer and recursive-descent parser that
 * turn what a reader types into the query tree. Errors carry the character range they are
 * about, so the editor can underline the exact spot.
 */
import type { DateValue, EntryState, Query, RelativeTime, Search, SortOrder } from './ast';
import { QUERY_LIMITS, QueryError } from './validate';

/** A problem in the text of a search, with the range of characters it is about. */
export class QuerySyntaxError extends QueryError {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
    this.name = 'QuerySyntaxError';
  }
}

/** Longest search accepted, in characters. */
export const MAX_SEARCH_LENGTH = 1000;
/** Longest single word, phrase or name. */
export const MAX_VALUE_LENGTH = 200;

export const FIELDS = [
  'feed',
  'folder',
  'tag',
  'is',
  'author',
  'title',
  'after',
  'before',
  'lang',
  'has',
  'domain',
  'sort',
] as const;
export type Field = (typeof FIELDS)[number];

const STATES: readonly EntryState[] = ['unread', 'read', 'starred', 'saved', 'due'];
const HAS = ['image', 'enclosure'] as const;
const SORTS: readonly SortOrder[] = ['newest', 'oldest', 'relevant'];

// ---- Lexer ----

type Token =
  | { type: 'word'; value: string; start: number; end: number }
  | { type: 'phrase'; value: string; start: number; end: number }
  | { type: 'field'; field: Field; value: string; quoted: boolean; start: number; end: number }
  | { type: 'or' | 'and' | 'minus' | 'lparen' | 'rparen'; start: number; end: number };

const isSpace = (c: string) => /\s/.test(c);
const ends = (c: string | undefined) => c === undefined || isSpace(c) || c === '(' || c === ')';

/** Closest field name to a typo, if it is close enough to be worth suggesting. */
function suggestField(name: string): Field | null {
  let best: Field | null = null;
  let bestDistance = 3;
  for (const field of FIELDS) {
    const d = editDistance(name, field);
    if (d < bestDistance) {
      best = field;
      bestDistance = d;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = row[j] ?? 0;
      row[j] = Math.min(
        (row[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = temp;
    }
  }
  return row[b.length] ?? 0;
}

/** Reads a quoted phrase starting at `i` (the opening quote). Returns its text and end. */
function readQuoted(input: string, i: number): { value: string; end: number } {
  let value = '';
  let j = i + 1;
  while (j < input.length && input[j] !== '"') {
    if (input[j] === '\\' && (input[j + 1] === '"' || input[j + 1] === '\\')) j++;
    value += input[j] ?? '';
    j++;
  }
  if (j >= input.length) {
    throw new QuerySyntaxError(
      'This quote is never closed. Add a " at the end of the phrase.',
      i,
      input.length,
    );
  }
  return { value, end: j + 1 };
}

function lex(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i] ?? '';
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (c === '(' || c === ')') {
      tokens.push({ type: c === '(' ? 'lparen' : 'rparen', start: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === '"') {
      const { value, end } = readQuoted(input, i);
      tokens.push({ type: 'phrase', value, start: i, end });
      i = end;
      continue;
    }
    // A minus right before a term, bracket or phrase negates it (inside a word like
    // "e-mail" it is just a letter, and "--" is text).
    const next = input[i + 1];
    if (c === '-' && next !== undefined && !isSpace(next) && next !== ')' && next !== '-') {
      tokens.push({ type: 'minus', start: i, end: i + 1 });
      i++;
      continue;
    }
    // A bare word, perhaps `field:value` or `field:"quoted value"`.
    const start = i;
    while (i < input.length && !ends(input[i]) && input[i] !== '"') i++;
    const word = input.slice(start, i);
    const colon = word.indexOf(':');
    const prefix = colon > 0 ? word.slice(0, colon).toLowerCase() : '';
    if (colon > 0 && (FIELDS as readonly string[]).includes(prefix)) {
      const field = prefix as Field;
      let value = word.slice(colon + 1);
      let quoted = false;
      if (value === '' && input[i] === '"') {
        const q = readQuoted(input, i);
        value = q.value;
        quoted = true;
        i = q.end;
      }
      if (value.trim() === '') {
        throw new QuerySyntaxError(
          `“${field}:” needs something after it, like ${example(field)}.`,
          start,
          i,
        );
      }
      tokens.push({ type: 'field', field, value, quoted, start, end: i });
      continue;
    }
    // `foldr:Tech` is almost certainly a typo; `https://…` and `10:30` are just text.
    if (colon > 0 && /^[a-z]+$/i.test(prefix) && word[colon + 1] !== '/') {
      const guess = suggestField(prefix);
      throw new QuerySyntaxError(
        guess
          ? `There’s no “${prefix}:” filter. Did you mean “${guess}:”?`
          : `There’s no “${prefix}:” filter. Put it in quotes to search for the text itself.`,
        start,
        start + colon + 1,
      );
    }
    if (word === 'OR') tokens.push({ type: 'or', start, end: i });
    else if (word === 'AND') tokens.push({ type: 'and', start, end: i });
    else tokens.push({ type: 'word', value: word, start, end: i });
  }
  return tokens;
}

function example(field: Field): string {
  switch (field) {
    case 'is':
      return 'is:unread';
    case 'has':
      return 'has:image';
    case 'after':
    case 'before':
      return `${field}:7d or ${field}:2026-12-01`;
    case 'sort':
      return 'sort:relevant';
    case 'lang':
      return 'lang:en';
    case 'domain':
      return 'domain:example.com';
    default:
      return `${field}:"a name"`;
  }
}

// ---- Values ----

function parseDate(value: string): DateValue | null {
  const ago = /^(\d{1,4})([hdwmy])$/.exec(value.toLowerCase());
  if (ago) {
    const amount = Number(ago[1]);
    if (amount < 1) return null;
    return { ago: { amount, unit: ago[2] as RelativeTime['unit'] } };
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!day) return null;
  const date = new Date(`${value}T00:00:00Z`);
  // Rejects 2026-02-30 and friends, which Date would roll over silently.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return { day: value };
}

function fieldNode(token: Extract<Token, { type: 'field' }>): Query | { sort: SortOrder } {
  const value = token.value;
  const fail = (message: string): never => {
    throw new QuerySyntaxError(message, token.start, token.end);
  };
  if (value.length > MAX_VALUE_LENGTH)
    fail(`This value is longer than ${String(MAX_VALUE_LENGTH)} characters.`);
  const lower = value.toLowerCase();
  switch (token.field) {
    case 'is':
      if (!(STATES as readonly string[]).includes(lower)) {
        fail(`“is:” takes unread, read, starred or saved, not “${value}”.`);
      }
      return { kind: 'state', state: lower as EntryState };
    case 'has':
      if (!(HAS as readonly string[]).includes(lower)) {
        fail(`“has:” takes image or enclosure, not “${value}”.`);
      }
      return { kind: 'has', what: lower as (typeof HAS)[number] };
    case 'sort':
      if (!(SORTS as readonly string[]).includes(lower)) {
        fail(`“sort:” takes newest, oldest or relevant, not “${value}”.`);
      }
      return { sort: lower as SortOrder };
    case 'after':
    case 'before': {
      const date = parseDate(value);
      if (!date) {
        return fail(
          `“${token.field}:” takes a date like 2026-12-01 or a span like 7d (h, d, w, m, y).`,
        );
      }
      return { kind: 'date', field: token.field, value: date };
    }
    case 'lang':
      if (!/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(value))
        fail(`“${value}” isn’t a language code like en or pt-BR.`);
      return { kind: 'lang', value: lower };
    case 'domain': {
      const host = lower
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/^www\./, '');
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host))
        fail(`“${value}” isn’t a site address like example.com.`);
      return { kind: 'domain', value: host };
    }
    case 'feed':
      return { kind: 'feedName', name: value.trim() };
    case 'folder':
      return { kind: 'folderName', name: value.trim() };
    case 'tag':
      return { kind: 'tagName', name: value.trim() };
    case 'author':
      return { kind: 'author', value: value.trim() };
    case 'title':
      return { kind: 'title', value: value.trim() };
  }
}

// ---- Parser ----

/**
 * Parses a search. Throws QuerySyntaxError (with the character range) for anything it
 * cannot read, and never returns a tree beyond QUERY_LIMITS.
 */
export function parseSearch(input: string): Search {
  if (input.length > MAX_SEARCH_LENGTH) {
    throw new QuerySyntaxError(
      `Searches can be up to ${String(MAX_SEARCH_LENGTH)} characters.`,
      MAX_SEARCH_LENGTH,
      input.length,
    );
  }
  const tokens = lex(input);
  let pos = 0;
  let sort: SortOrder | null = null;
  let terms = 0;
  const peek = () => tokens[pos];

  const count = (start: number, end: number) => {
    if (++terms > QUERY_LIMITS.maxTerms) {
      throw new QuerySyntaxError(
        `This search has more than ${String(QUERY_LIMITS.maxTerms)} parts.`,
        start,
        end,
      );
    }
  };

  // orExpr := andExpr ('OR' andExpr)*
  function orExpr(depth: number): Query | null {
    const parts: Query[] = [];
    const first = andExpr(depth);
    if (first) parts.push(first);
    for (let or = peek(); or?.type === 'or'; or = peek()) {
      pos++;
      const next = andExpr(depth);
      if (!first || !next) {
        throw new QuerySyntaxError('“OR” needs something on both sides.', or.start, or.end);
      }
      parts.push(next);
    }
    if (parts.length === 0) return null;
    return parts.length === 1 ? (parts[0] ?? null) : { kind: 'or', queries: parts };
  }

  // andExpr := unary (('AND')? unary)*
  function andExpr(depth: number): Query | null {
    const parts: Query[] = [];
    for (;;) {
      const token = peek();
      if (!token || token.type === 'or' || token.type === 'rparen') break;
      if (token.type === 'and') {
        pos++;
        const after = peek();
        if (
          parts.length === 0 ||
          !after ||
          after.type === 'or' ||
          after.type === 'rparen' ||
          after.type === 'and'
        ) {
          throw new QuerySyntaxError(
            '“AND” needs something on both sides.',
            token.start,
            token.end,
          );
        }
        continue;
      }
      const node = unary(depth);
      if (node) parts.push(node);
    }
    if (parts.length === 0) return null;
    return parts.length === 1 ? (parts[0] ?? null) : { kind: 'and', queries: parts };
  }

  // unary := '-' unary | primary
  function unary(depth: number): Query | null {
    const token = peek();
    if (token?.type === 'minus') {
      pos++;
      if (depth + 1 > QUERY_LIMITS.maxDepth)
        throw new QuerySyntaxError('This search is nested too deeply.', token.start, token.end);
      const next = peek();
      if (next?.type === 'field' && next.field === 'sort') {
        throw new QuerySyntaxError('“sort:” can’t be negated.', token.start, next.end);
      }
      const inner = unary(depth + 1);
      if (!inner)
        throw new QuerySyntaxError(
          '“-” needs something to leave out right after it.',
          token.start,
          token.end,
        );
      count(token.start, token.end);
      return { kind: 'not', query: inner };
    }
    return primary(depth);
  }

  // primary := '(' orExpr ')' | field | phrase | word
  function primary(depth: number): Query | null {
    const token = peek();
    if (!token) return null;
    pos++;
    switch (token.type) {
      case 'lparen': {
        if (depth + 1 > QUERY_LIMITS.maxDepth)
          throw new QuerySyntaxError('This search is nested too deeply.', token.start, token.end);
        const inner = orExpr(depth + 1);
        const close = peek();
        if (close?.type !== 'rparen') {
          throw new QuerySyntaxError(
            'This bracket is never closed. Add a “)”.',
            token.start,
            token.end,
          );
        }
        pos++;
        if (!inner) throw new QuerySyntaxError('These brackets are empty.', token.start, close.end);
        return inner;
      }
      case 'rparen':
        throw new QuerySyntaxError('This “)” has no matching “(”.', token.start, token.end);
      case 'phrase':
      case 'word': {
        const value = token.value.trim();
        if (value === '') return null;
        if (value.length > MAX_VALUE_LENGTH) {
          throw new QuerySyntaxError(
            `This is longer than ${String(MAX_VALUE_LENGTH)} characters.`,
            token.start,
            token.end,
          );
        }
        count(token.start, token.end);
        return { kind: 'text', value, phrase: token.type === 'phrase' };
      }
      case 'field': {
        const node = fieldNode(token);
        if ('sort' in node) {
          if (sort !== null && sort !== node.sort) {
            throw new QuerySyntaxError('Only one “sort:” per search.', token.start, token.end);
          }
          if (depth > 0)
            throw new QuerySyntaxError('“sort:” goes outside brackets.', token.start, token.end);
          sort = node.sort;
          return null;
        }
        count(token.start, token.end);
        return node;
      }
      default:
        throw new QuerySyntaxError(
          `“${token.type.toUpperCase()}” can’t start a search.`,
          token.start,
          token.end,
        );
    }
  }

  const query = orExpr(0);
  const stray = peek();
  if (stray) {
    throw new QuerySyntaxError(
      stray.type === 'rparen'
        ? 'This “)” has no matching “(”.'
        : 'This part of the search can’t be read.',
      stray.start,
      stray.end,
    );
  }
  return { query: query ?? { kind: 'all' }, sort };
}
