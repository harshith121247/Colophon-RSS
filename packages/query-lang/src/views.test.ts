import { describe, expect, it } from 'vitest';
import { q } from './ast';
import { isViewKey, viewQuery } from './views';

const ID = '0190a8e2-7b3c-7d4e-8f00-123456789abc';

describe('views', () => {
  it('turns view keys into queries', () => {
    expect(viewQuery('all')).toEqual(q.all());
    expect(viewQuery('starred')).toEqual(q.state('starred'));
    expect(viewQuery(`folder:${ID}`, 'unread')).toEqual(q.and(q.folder(ID), q.state('unread')));
    expect(viewQuery(`tag:${ID}`, 'read')).toEqual(q.and(q.tag(ID), q.state('read')));
    expect(viewQuery(`subscription:${ID}`)).toEqual(q.subscription(ID));
  });

  it('refuses anything else', () => {
    for (const bad of ['', 'ALL', 'folder:', `folder:${ID}x`, `feed:${ID}`, "all' or 1=1"]) {
      expect(isViewKey(bad)).toBe(false);
      expect(() => viewQuery(bad)).toThrow(/Unknown view/);
    }
    expect(() => viewQuery(`smart:${ID}`)).toThrow(/not available yet/);
  });
});
