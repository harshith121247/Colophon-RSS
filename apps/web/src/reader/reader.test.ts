// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyName, useShortcuts, type Command } from './commands';
import { listPath } from './data';
import { countLabel, duration, inDays, minutesFor, plural, when } from './format';
import { readPlace, stateOf, writePlace } from './place';
import { arrange, clearShelf, openedToday, recordOpened, type Book } from './shelf';

describe('dates and numbers', () => {
  const now = new Date('2026-12-23T20:00:00Z');
  it.each([
    ['2026-12-23T03:05:00Z', '3:05'],
    ['2026-12-24T03:00:00Z', '3:00'], // a website with its clock ahead
    ['2026-12-22T23:59:00Z', 'Yesterday'],
    ['2026-12-20T12:00:00Z', 'Sunday'],
    ['2026-12-12T12:00:00Z', '12 Dec'],
    ['2025-12-12T12:00:00Z', '12 Dec 2025'],
  ])('%s reads as %s', (iso, words) => {
    expect(when(iso, now, 'UTC').replace(/^0/, '')).toBe(words);
  });

  it('decides what "yesterday" is in the reader’s own time zone', () => {
    // 01:30 on the 24th in Kolkata, so the afternoon before is already yesterday there.
    expect(when('2026-12-23T10:00:00Z', now, 'Asia/Kolkata')).toBe('Yesterday');
  });

  it('says when something comes back', () => {
    const back = (days: number) => inDays(new Date(now.getTime() + days * 86_400_000), now);
    expect([0.2, 1, 3, 7, 21].map(back)).toEqual([
      'tomorrow',
      'tomorrow',
      'in 3 days',
      'in a week',
      'in 3 weeks',
    ]);
  });

  it('writes lengths and counts plainly', () => {
    expect([minutesFor(null), minutesFor(0), minutesFor(20), minutesFor(1150)]).toEqual([
      null,
      null,
      1,
      5,
    ]);
    expect([duration(9), duration(60), duration(75)]).toEqual([
      '9\u00a0min',
      '1\u00a0h',
      '1\u00a0h\u00a015\u00a0min',
    ]);
    expect([plural(1, 'feed'), plural(1200, 'feed')]).toEqual(['1 feed', '1,200 feeds']);
    expect([countLabel(999), countLabel(1000)]).toEqual(['999', '999+']);
  });
});

describe('the address', () => {
  const read = (text: string) => readPlace(new URLSearchParams(text));
  it('holds where the reader is, and nothing when that is the usual place', () => {
    const start = { view: 'all', show: null, q: null, entry: null, add: null };
    expect(writePlace(start)).toBe('/');
    expect(read('')).toEqual(start);
    const deep = { view: 'starred', show: 'unread' as const, q: 'a & b', entry: 42, add: 'food' };
    expect(read(writePlace(deep).slice(2))).toEqual(deep);
    expect(read(writePlace({ ...start, q: '' }).slice(2)).q).toBe('');
  });

  it('knows Explore and its topics, which the API’s own views don’t include', () => {
    expect(read('view=explore').view).toBe('explore');
    expect(read('view=explore:real-estate').view).toBe('explore:real-estate');
    expect(read('view=explore:../me').view).toBe('all');
    expect(stateOf(read('view=explore'))).toBe('all');
    expect(listPath({ view: 'explore', state: 'all', q: null })).toBe('/api/explore');
    expect(listPath({ view: 'explore:ai', state: 'all', q: null })).toBe('/api/explore?topic=ai');
  });

  it('ignores nonsense', () => {
    expect(read('view=%3Cscript%3E&show=x&entry=-3')).toEqual(read(''));
    expect(read('entry=1.5').entry).toBeNull();
  });

  it('shows unread articles for feeds and everything for kept things and searches', () => {
    expect(stateOf(read(''))).toBe('unread');
    expect(stateOf(read('view=starred'))).toBe('all');
    expect(stateOf(read('q=x'))).toBe('all');
    expect(stateOf(read('q=x&show=unread'))).toBe('unread');
  });
});

describe('the shelf', () => {
  beforeEach(clearShelf);
  const book = (id: number, minutes = 1): Book => ({ id, title: `Book ${String(id)}`, minutes });

  it('remembers each article once, for today only', () => {
    const today = new Date(2026, 11, 23, 9);
    recordOpened(book(1), today);
    recordOpened(book(1), today);
    recordOpened(book(2), today);
    expect(openedToday(today).map((b) => b.id)).toEqual([1, 2]);
    expect(openedToday(new Date(2026, 11, 24, 0, 1))).toEqual([]);
  });

  it('survives damaged or refused storage', () => {
    localStorage.setItem('colophon.opened', '{oops');
    expect(openedToday()).toEqual([]);
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => {
      recordOpened(book(1));
    }).not.toThrow();
    refuse.mockRestore();
  });

  it('gives each of ten its own book, then piles all but the seven longest', () => {
    const ten = Array.from({ length: 10 }, (_, i) => book(i));
    expect(arrange(ten)).toEqual({ books: ten, pile: [] });
    const eleven = Array.from({ length: 11 }, (_, i) => book(i, i));
    const { books, pile } = arrange(eleven);
    expect(books.map((b) => b.id)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(pile.map((b) => b.id)).toEqual([0, 1, 2, 3]);
  });
});

describe('shortcuts', () => {
  afterEach(cleanup);
  const setup = (paused = false) => {
    const ran: string[] = [];
    const command = (key: string, off = false): Command => ({
      id: key,
      label: key,
      key,
      group: 'x',
      off,
      run: () => ran.push(key),
    });
    renderHook(() => {
      useShortcuts(
        ['j', 'Shift A', 'g s', 's', 'Ctrl K', 'x'].map((k) => command(k, k === 'x')),
        paused,
      );
    });
    const press = (
      key: string,
      init: KeyboardEventInit = {},
      target: EventTarget = document.body,
    ) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
    return { ran, press };
  };

  it('names keys the way the shortcut list writes them', () => {
    const key = (name: string, shiftKey = false, ctrlKey = false) =>
      keyName({ key: name, shiftKey, ctrlKey, metaKey: false });
    expect([key('j'), key('A', true), key('?', true), key('k', false, true)]).toEqual([
      'j',
      'Shift A',
      '?',
      'Ctrl K',
    ]);
  });

  it('runs single keys, held Shift, and one key after another', () => {
    const { ran, press } = setup();
    press('j');
    press('Shift', { shiftKey: true });
    press('A', { shiftKey: true });
    press('g');
    press('s');
    press('s');
    press('x');
    expect(ran).toEqual(['j', 'Shift A', 'g s', 's']);
  });

  it('leaves typing alone, except for Ctrl keys', () => {
    const { ran, press } = setup();
    const box = document.body.appendChild(document.createElement('input'));
    press('j', {}, box);
    press('k', { ctrlKey: true }, box);
    box.remove();
    expect(ran).toEqual(['Ctrl K']);
  });

  it('is off while a dialog is open', () => {
    const { ran, press } = setup(true);
    press('j');
    expect(ran).toEqual([]);
  });
});
