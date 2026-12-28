'use client';

import { viewKeySchema } from '@colophon/contracts';
import { useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

/** Explore is the website's own page, not one of the reader's views: `explore` or `explore:ai`. */
const EXPLORE = /^explore(?::[a-z-]{1,40})?$/;
export const isExplore = (view: string) => EXPLORE.test(view);

/** The page for tidying up feeds: no list of articles, so not a view of the API's either. */
export const TIDY = 'tidy';

/** Where the reader is. It lives in the address, so Back, reload and links all work. */
export interface Place {
  view: string;
  /** Null when the view shows its usual articles (unread for feeds, everything for starred). */
  show: 'unread' | 'all' | null;
  /** A search; empty text is the search screen before typing. */
  q: string | null;
  entry: number | null;
  /** Adding feeds: '' for all topics, or the open topic. Null when not. */
  add: string | null;
}

export function readPlace(params: URLSearchParams): Place {
  const asked = params.get('view') ?? 'all';
  const view = viewKeySchema.safeParse(asked);
  const show = params.get('show');
  const entry = Number(params.get('entry'));
  return {
    view: view.success ? view.data : isExplore(asked) || asked === TIDY ? asked : 'all',
    show: show === 'unread' || show === 'all' ? show : null,
    q: params.get('q'),
    entry: Number.isSafeInteger(entry) && entry > 0 ? entry : null,
    add: params.get('add'),
  };
}

export function writePlace(place: Place): string {
  const params = new URLSearchParams();
  if (place.view !== 'all') params.set('view', place.view);
  if (place.show) params.set('show', place.show);
  if (place.q !== null) params.set('q', place.q);
  if (place.entry !== null) params.set('entry', String(place.entry));
  if (place.add !== null) params.set('add', place.add);
  const text = params.toString();
  return text === '' ? '/' : `/?${text}`;
}

/** Kept things (starred, saved, tags, searches) show everything; feeds show what's unread. */
export function stateOf(place: Place): 'unread' | 'all' {
  if (place.show) return place.show;
  return place.q === null && /^(?:all|folder|subscription|smart)/.test(place.view)
    ? 'unread'
    : 'all';
}

const MOVED = 'colophon:moved';
const subscribe = (changed: () => void) => {
  addEventListener('popstate', changed);
  addEventListener(MOVED, changed);
  return () => {
    removeEventListener('popstate', changed);
    removeEventListener(MOVED, changed);
  };
};

/**
 * Reads the address itself rather than through `useSearchParams`, which catches up a moment
 * later: too late for a search box, where letters typed in between would be lost.
 */
export function usePlace() {
  const params = useSearchParams();
  const search = useSyncExternalStore(
    subscribe,
    () => location.search,
    () => `?${params.toString()}`,
  );
  const place = useMemo(() => readPlace(new URLSearchParams(search)), [search]);
  const go = useCallback((next: Partial<Place>, how: 'push' | 'replace' = 'push') => {
    const current = readPlace(new URLSearchParams(location.search));
    // Going to a view, a search or an article leaves the page for adding feeds.
    const url = writePlace({ ...current, add: null, ...next });
    // Next.js follows these; no request is made, so moving around is instant.
    if (how === 'push') history.pushState(null, '', url);
    else history.replaceState(null, '', url);
    dispatchEvent(new Event(MOVED));
  }, []);
  return [place, go] as const;
}
