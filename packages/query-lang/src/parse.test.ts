import { PgDialect } from 'drizzle-orm/pg-core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { q, type Query, type Search } from './ast';
import { compileQuery, compileRank } from './compile';
import { QuerySyntaxError, parseSearch } from './parse';
import { printSearch } from './print';
import { QueryError } from './validate';

const USER = '0190a8e2-7b3c-7d4e-8f00-000000000001';
const dialect = new PgDialect();
const render = (query: Query, options = { now: new Date('2026-12-22T12:00:00Z') }) => {
  const out = dialect.sqlToQuery(compileQuery(query, USER, options));
  return { sql: out.sql, params: out.params };
};

const errorOf = (input: string) => {
  try {
    parseSearch(input);
  } catch (err) {
    if (err instanceof QuerySyntaxError)
      return { message: err.message, at: input.slice(err.start, err.end) };
    throw err;
  }
  throw new Error(`expected “${input}” to fail`);
};

describe('parseSearch', () => {
  it('reads words, phrases, negation, OR and brackets', () => {
    expect(parseSearch('rust async')).toEqual({
      query: q.and(q.text('rust'), q.text('async')),
      sort: null,
    });
    expect(parseSearch('"type safety" -java')).toEqual({
      query: q.and(q.text('type safety', true), q.not(q.text('java'))),
      sort: null,
    });
    // AND binds tighter than OR.
    expect(parseSearch('a b OR c').query).toEqual(
      q.or(q.and(q.text('a'), q.text('b')), q.text('c')),
    );
    expect(parseSearch('a (b OR c)').query).toEqual(
      q.and(q.text('a'), q.or(q.text('b'), q.text('c'))),
    );
    expect(parseSearch('-(b OR c)').query).toEqual(q.not(q.or(q.text('b'), q.text('c'))));
    expect(parseSearch('-"exact words"').query).toEqual(q.not(q.text('exact words', true)));
    expect(parseSearch('a AND b').query).toEqual(q.and(q.text('a'), q.text('b')));
    expect(parseSearch('   ')).toEqual({ query: q.all(), sort: null });
  });

  it('keeps hyphens, URLs and times inside words', () => {
    expect(parseSearch('e-mail').query).toEqual(q.text('e-mail'));
    expect(parseSearch('https://example.com/a').query).toEqual(q.text('https://example.com/a'));
    expect(parseSearch('10:30').query).toEqual(q.text('10:30'));
    expect(parseSearch('-- or').query).toEqual(q.and(q.text('--'), q.text('or')));
  });

  it('reads every filter, ignoring the case of filter names', () => {
    const { query, sort } = parseSearch(
      'FOLDER:Tech feed:"Rust Weekly" tag:later is:unread Has:Image has:enclosure author:"Ada L" ' +
        'title:release lang:pt-BR domain:https://www.Example.com/x after:7d before:2026-12-01 sort:relevant',
    );
    expect(sort).toBe('relevant');
    expect(query).toEqual(
      q.and(
        { kind: 'folderName', name: 'Tech' },
        { kind: 'feedName', name: 'Rust Weekly' },
        { kind: 'tagName', name: 'later' },
        q.state('unread'),
        { kind: 'has', what: 'image' },
        { kind: 'has', what: 'enclosure' },
        { kind: 'author', value: 'Ada L' },
        { kind: 'title', value: 'release' },
        { kind: 'lang', value: 'pt-br' },
        { kind: 'domain', value: 'example.com' },
        { kind: 'date', field: 'after', value: { ago: { amount: 7, unit: 'd' } } },
        { kind: 'date', field: 'before', value: { day: '2026-12-01' } },
      ),
    );
    expect(parseSearch('folder:"Say \\"hi\\""').query).toEqual({
      kind: 'folderName',
      name: 'Say "hi"',
    });
  });

  it('points at the exact problem, in plain words', () => {
    expect(errorOf('rust "async')).toEqual({
      message: expect.stringMatching(/never closed/) as string,
      at: '"async',
    });
    expect(errorOf('foldr:Tech news')).toEqual({
      message: 'There’s no “foldr:” filter. Did you mean “folder:”?',
      at: 'foldr:',
    });
    expect(errorOf('zzzz:x')).toMatchObject({
      message: expect.stringMatching(/Put it in quotes/) as string,
    });
    expect(errorOf('is:unred')).toEqual({
      message: '“is:” takes unread, read, starred or saved, not “unred”.',
      at: 'is:unred',
    });
    expect(errorOf('after:last-week')).toMatchObject({ at: 'after:last-week' });
    expect(errorOf('before:2026-02-30')).toMatchObject({ at: 'before:2026-02-30' });
    expect(errorOf('folder:')).toMatchObject({
      message: expect.stringMatching(/needs something after it/) as string,
    });
    expect(errorOf('(a b')).toMatchObject({
      message: expect.stringMatching(/never closed/) as string,
      at: '(',
    });
    expect(errorOf('a b)')).toMatchObject({
      message: expect.stringMatching(/no matching/) as string,
      at: ')',
    });
    expect(errorOf('()')).toMatchObject({ message: 'These brackets are empty.' });
    expect(errorOf('OR a')).toMatchObject({
      message: '“OR” needs something on both sides.',
      at: 'OR',
    });
    expect(errorOf('a OR')).toMatchObject({ at: 'OR' });
    expect(errorOf('a AND')).toMatchObject({ at: 'AND' });
    expect(errorOf('-sort:newest')).toMatchObject({ message: '“sort:” can’t be negated.' });
    expect(errorOf('sort:newest sort:oldest')).toMatchObject({
      message: 'Only one “sort:” per search.',
    });
    expect(errorOf('(sort:newest)')).toMatchObject({ message: '“sort:” goes outside brackets.' });
    expect(errorOf('lang:english!')).toMatchObject({ at: 'lang:english!' });
    expect(errorOf('domain:localhost')).toMatchObject({ at: 'domain:localhost' });
  });

  it('refuses searches that are too long, too large or too deep', () => {
    expect(() => parseSearch('a'.repeat(1001))).toThrow(QuerySyntaxError);
    expect(() =>
      parseSearch(Array.from({ length: 65 }, (_, i) => `w${String(i)}`).join(' ')),
    ).toThrow(/more than 64 parts/);
    expect(() => parseSearch(`${'('.repeat(9)}a${')'.repeat(9)}`)).toThrow(/nested too deeply/);
    expect(() => parseSearch(`${'-'.repeat(9)}a`)).not.toThrow(); // "---------a" is a word, not nine minuses
    expect(() => parseSearch(`title:${'x'.repeat(201)}`)).toThrow(/longer than 200/);
  });
});

describe('printSearch', () => {
  it('writes the standard form', () => {
    expect(
      printSearch(parseSearch('Folder:Tech   "type safety" -Java (a OR b) SORT:Relevant')),
    ).toBe('folder:Tech "type safety" -Java (a OR b) sort:relevant');
    expect(printSearch(parseSearch('folder:"My Tech" -(-x) title:"a(b)"'))).toBe(
      'folder:"My Tech" -(-x) title:"a(b)"',
    );
    expect(printSearch({ query: q.all(), sort: 'oldest' })).toBe('sort:oldest');
    expect(() => printSearch({ query: q.folder(USER), sort: null })).toThrow(QueryError);
  });

  // Search trees the text language can produce.
  const word = fc.stringMatching(/^[a-z0-9éüß]{1,10}$/);
  const text = fc
    .string({ minLength: 1, maxLength: 40 })
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const leaf: fc.Arbitrary<Query> = fc.oneof(
    word.map((value) => q.text(value)),
    text.map((value) => q.text(value, true)),
    fc.constantFrom<Query>(
      q.state('unread'),
      q.state('starred'),
      { kind: 'has', what: 'image' },
      { kind: 'has', what: 'enclosure' },
    ),
    text.map((name): Query => ({ kind: 'folderName', name })),
    text.map((name): Query => ({ kind: 'feedName', name })),
    text.map((name): Query => ({ kind: 'tagName', name })),
    text.map((value): Query => ({ kind: 'author', value })),
    text.map((value): Query => ({ kind: 'title', value })),
    fc.constantFrom<Query>(
      { kind: 'lang', value: 'en' },
      { kind: 'lang', value: 'pt-br' },
      { kind: 'domain', value: 'news.example.com' },
    ),
    fc
      .record({
        field: fc.constantFrom<'after' | 'before'>('after', 'before'),
        value: fc.oneof(
          fc.constantFrom({ day: '2026-12-01' }, { day: '2024-02-29' }),
          fc.record({
            ago: fc.record({
              amount: fc.integer({ min: 1, max: 999 }),
              unit: fc.constantFrom<'h' | 'd' | 'w' | 'm' | 'y'>('h', 'd', 'w', 'm', 'y'),
            }),
          }),
        ),
      })
      .map((d): Query => ({ kind: 'date', ...d })),
  );
  const tree: fc.Arbitrary<Query> = fc.letrec<{ node: Query }>((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      leaf,
      tie('node').map((query): Query => ({ kind: 'not', query })),
      fc
        .array(tie('node'), { minLength: 2, maxLength: 3 })
        .map((queries): Query => ({ kind: 'and', queries })),
      fc
        .array(tie('node'), { minLength: 2, maxLength: 3 })
        .map((queries): Query => ({ kind: 'or', queries })),
    ),
  })).node;
  const search: fc.Arbitrary<Search> = fc.record({
    query: tree,
    sort: fc.constantFrom<Search['sort']>(null, 'newest', 'oldest', 'relevant'),
  });

  it('parses back to the same tree (property)', async () => {
    await fc.assert(
      fc.property(search, (s) => {
        let text: string;
        try {
          text = printSearch(s);
          parseSearch(text);
        } catch (err) {
          // Random trees can exceed the size limits; those are refused, never misread.
          fc.pre(!(err instanceof QueryError && /deeply|parts/.test(err.message)));
          throw err;
        }
        expect(parseSearch(text)).toEqual(s);
      }),
      { numRuns: 3000 },
    );
  });

  it('parse ∘ print ∘ parse = parse on typed-in searches (property)', async () => {
    const fragment = fc.oneof(
      word,
      fc.constantFrom(
        'OR',
        'AND',
        '-',
        '(',
        ')',
        '"',
        'is:unread',
        'folder:Tech',
        'folder:"My Tech"',
        'after:7d',
        'sort:relevant',
        '-x',
        'e-mail',
        'a:b',
      ),
      fc.string({ maxLength: 6 }),
    );
    await fc.assert(
      fc.property(
        fc.array(fragment, { maxLength: 12 }).map((parts) => parts.join(' ')),
        (input) => {
          let first: Search;
          try {
            first = parseSearch(input);
          } catch (err) {
            expect(err).toBeInstanceOf(QuerySyntaxError);
            const e = err as QuerySyntaxError;
            expect(e.start).toBeGreaterThanOrEqual(0);
            expect(e.end).toBeLessThanOrEqual(input.length);
            return;
          }
          expect(parseSearch(printSearch(first))).toEqual(first);
        },
      ),
      { numRuns: 5000 },
    );
  });

  it('never fails with anything but a readable error, whatever is typed (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (input) => {
        try {
          parseSearch(input);
        } catch (err) {
          expect(err).toBeInstanceOf(QuerySyntaxError);
        }
      }),
      { numRuns: 5000 },
    );
  });

  describe('compiling', () => {
    it('puts no typed text into the SQL itself, whatever it contains (property)', async () => {
      const base = render(parseSearch('"x" folder:x feed:x tag:x author:x title:x').query).sql;
      await fc.assert(
        fc.property(text, (value) => {
          const query: Query = q.and(
            q.text(value, true),
            { kind: 'folderName', name: value },
            { kind: 'feedName', name: value },
            { kind: 'tagName', name: value },
            { kind: 'author', value },
            { kind: 'title', value },
          );
          const out = render(query);
          // The statement is the same text for every value: values only ever travel as parameters.
          expect(out.sql).toBe(base);
          expect(out.params).toContain(value);
        }),
        { numRuns: 2000 },
      );
    });

    it('compiles every filter (snapshot)', () => {
      const out = render(
        parseSearch(
          '"type safety" rust -java folder:Tech feed:"Rust Weekly" tag:later is:unread has:image has:enclosure ' +
            'author:ada_100% title:release lang:pt domain:example.com after:7d before:2026-12-01',
        ).query,
      );
      expect(out).toMatchSnapshot();
    });

    it('treats LIKE characters in typed text literally', () => {
      expect(render({ kind: 'author', value: '50%_off\\' }).params).toContain('%50\\%\\_off\\\\%');
    });

    it('resolves relative dates from the given time, by the calendar for months and years', () => {
      const at = (value: string) => render(parseSearch(`after:${value}`).query).params[0];
      expect(at('12h')).toBe('2026-12-22T00:00:00.000Z');
      expect(at('2w')).toBe('2026-12-08T12:00:00.000Z');
      expect(at('1m')).toBe('2026-11-22T12:00:00.000Z');
      expect(at('1y')).toBe('2025-12-22T12:00:00.000Z');
      expect(() => compileQuery(parseSearch('after:1d').query, USER)).toThrow(/current time/);
    });

    it('keeps very common words off the word index, with the same meaning', () => {
      const out = dialect.sqlToQuery(
        compileQuery(parseSearch('Data science').query, USER, { commonWords: new Set(['data']) }),
      );
      expect(out.sql).toContain("(e.search_vector || ''::tsvector) @@");
      expect(out.sql).toMatch(/and e\.search_vector @@/);
    });

    it('adds a typo-tolerant title match only when asked', () => {
      const exact = render(q.text('rsut'));
      const fuzzy = dialect.sqlToQuery(compileQuery(q.text('rsut'), USER, { fuzzy: true }));
      expect(exact.sql).not.toContain('<%');
      expect(fuzzy.sql).toContain('<% coalesce(e.title');
    });

    it('ranks by the words being searched for, not the ones left out', () => {
      expect(compileRank(parseSearch('is:unread folder:x').query)).toBeNull();
      const rank = compileRank(parseSearch('rust -java (async OR tokio)').query);
      const out = rank ? dialect.sqlToQuery(rank) : null;
      expect(out?.params).toEqual([
        'colophon_en',
        'rust',
        'colophon_simple',
        'rust',
        'colophon_en',
        'async',
        'colophon_simple',
        'async',
        'colophon_en',
        'tokio',
        'colophon_simple',
        'tokio',
      ]);
    });
  });
});
