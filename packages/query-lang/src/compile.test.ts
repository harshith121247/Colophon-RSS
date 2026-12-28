import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { QueryError, compileQuery, q, validateQuery, type Query } from './index';

const dialect = new PgDialect();
const USER = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const FOLDER = '0190a1b2-c3d4-7e5f-8a9b-000000000001';
const SUB = '0190a1b2-c3d4-7e5f-8a9b-000000000002';
const TAG = '0190a1b2-c3d4-7e5f-8a9b-000000000003';
const render = (query: Query) => {
  const { sql, params } = dialect.sqlToQuery(compileQuery(query, USER));
  return { sql, params };
};

describe('compileQuery', () => {
  it('compiles each kind of filter with bound parameters', () => {
    expect(render(q.all())).toEqual({ sql: 'true', params: [] });
    expect(render(q.subscription(SUB))).toEqual({ sql: 's.id = $1::uuid', params: [SUB] });
    expect(render(q.state('starred')).sql).toBe('u.starred_at is not null');
    expect(render(q.state('saved')).sql).toBe('u.saved_at is not null');
    expect(render(q.state('unread')).sql).toBe(
      'not coalesce(u.read_override, s.id is null or e.id <= s.read_watermark_entry_id)',
    );
    const folder = render(q.folder(FOLDER));
    expect(folder.sql).toMatch(/f\.user_id = \$1::uuid/);
    expect(folder.params).toEqual([USER, FOLDER, FOLDER]);
    expect(render(q.tag(TAG)).params).toEqual([USER, TAG]);
  });

  it('combines filters', () => {
    const out = render(
      q.and(q.folder(FOLDER), q.not(q.state('read')), q.or(q.state('starred'), q.tag(TAG))),
    );
    expect(out.sql).toMatch(
      /^\(s\.folder_id in .* and not coalesce\(coalesce.*, false\) and \(u\.starred_at is not null or exists/s,
    );
    expect(out.params).toEqual([USER, FOLDER, FOLDER, USER, TAG]);
  });

  it('never puts a value into the SQL text', () => {
    const out = render(q.and(q.subscription(SUB), q.folder(FOLDER), q.tag(TAG)));
    for (const value of [SUB, FOLDER, TAG, USER]) expect(out.sql).not.toContain(value);
  });
});

describe('validateQuery', () => {
  it('refuses malformed ids (no injection through ids)', () => {
    for (const bad of ["x' or 1=1 --", '', 'not-a-uuid']) {
      expect(() => compileQuery(q.subscription(bad), USER)).toThrow(QueryError);
      expect(() => compileQuery(q.folder(bad), USER)).toThrow(QueryError);
      expect(() => compileQuery(q.tag(bad), USER)).toThrow(QueryError);
    }
  });

  it('limits depth, size, and empty groups', () => {
    let deep: Query = q.all();
    for (let i = 0; i < 10; i++) deep = q.not(deep);
    const wide = q.or(...Array.from({ length: 70 }, () => q.state('read')));
    expect(() => {
      validateQuery(deep);
    }).toThrow(/nested too deeply/);
    expect(() => {
      validateQuery(wide);
    }).toThrow(/too many/);
    expect(() => {
      validateQuery(q.and());
    }).toThrow(/empty group/);
    expect(() => {
      validateQuery(q.and(q.state('unread'), q.folder(FOLDER)));
    }).not.toThrow();
  });
});
