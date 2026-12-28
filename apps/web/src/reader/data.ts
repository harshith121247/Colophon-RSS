'use client';

import type {
  Counts,
  EntryAction,
  EntryDetail,
  EntryListItem,
  EntryPage,
  FolderDto,
  SmartFolderDto,
  SubscriptionDto,
  TagDto,
  UndoResult,
  ReturnPace,
} from '@colophon/contracts';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, getMe, type Me, type Wire } from '../lib/api';
import { afterKeeping, isDue } from './due';
import { isExplore } from './place';

export type Item = Wire<EntryListItem>;
export type Detail = Wire<EntryDetail>;
export type Subscription = Wire<SubscriptionDto>;
export type Folder = Wire<FolderDto>;
export type SmartFolder = Wire<SmartFolderDto>;
type Pages = InfiniteData<Wire<EntryPage>, number | undefined>;

export interface ListQuery {
  view: string;
  state: 'unread' | 'all';
  q: string | null;
}

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: getMe });

export const useCounts = () =>
  useQuery({ queryKey: ['counts'], queryFn: () => api<Counts>('GET', '/api/counts') });

/** Everything in the sidebar. */
export function useLibrary() {
  const subscriptions = useQuery({
    queryKey: ['library', 'subscriptions'],
    queryFn: async () =>
      (await api<{ subscriptions: Subscription[] }>('GET', '/api/subscriptions')).subscriptions,
  });
  const folders = useQuery({
    queryKey: ['library', 'folders'],
    queryFn: async () => (await api<{ folders: Folder[] }>('GET', '/api/folders')).folders,
  });
  const tags = useQuery({
    queryKey: ['library', 'tags'],
    queryFn: async () => (await api<{ tags: TagDto[] }>('GET', '/api/tags')).tags,
  });
  const smart = useQuery({
    queryKey: ['library', 'smart'],
    queryFn: async () =>
      (await api<{ smartFolders: SmartFolder[] }>('GET', '/api/smart-folders')).smartFolders,
  });
  return {
    subscriptions: subscriptions.data,
    folders: folders.data ?? [],
    tags: tags.data ?? [],
    smart: smart.data ?? [],
    error: subscriptions.error,
  };
}
export type Library = ReturnType<typeof useLibrary>;

const listKey = ({ view, state, q }: ListQuery) => ['entries', view, state, q ?? ''] as const;

/** Where a list's page comes from. */
export function listPath(list: ListQuery, after?: number): `/api/${string}` {
  if (isExplore(list.view)) {
    const topic = list.view.split(':')[1];
    return topic === undefined ? '/api/explore' : `/api/explore?topic=${topic}`;
  }
  const params = new URLSearchParams({ view: list.view, state: list.state, limit: '50' });
  if (list.q) params.set('q', list.q);
  if (after !== undefined) params.set('after', String(after));
  return `/api/entries?${params.toString()}`;
}

/**
 * One list, page by page. It is never refreshed behind the reader's back: an article they just
 * read stays where it was until they leave the list or ask for the new ones.
 */
export function useEntries(list: ListQuery, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: listKey(list),
    enabled,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api<Wire<EntryPage>>('GET', listPath(list, pageParam)),
    // Explore is one page and has no cursor.
    getNextPageParam: (page) => (page as Partial<typeof page>).nextCursor ?? undefined,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export const useEntry = (id: number | null) =>
  useQuery({
    queryKey: ['entry', id],
    enabled: id !== null,
    queryFn: () => api<Detail>('GET', `/api/entries/${String(id)}`),
    staleTime: 5 * 60_000,
  });

/** Loads an article ahead of time, so the next one opens at once. */
export function prefetchEntry(client: QueryClient, id: number) {
  client
    .query({
      queryKey: ['entry', id],
      queryFn: () => api<Detail>('GET', `/api/entries/${String(id)}`),
      staleTime: 5 * 60_000,
    })
    .catch(() => undefined); // A failed look ahead is no news; opening it will ask again.
}

/** Forgets every list, so the next one opened is fetched fresh. */
export function dropLists(client: QueryClient) {
  client.removeQueries({ queryKey: ['entries'], type: 'inactive' });
}

const paceOf = (client: QueryClient) =>
  client.getQueryData<Me>(['me'])?.preferences.returning ?? 'usual';

/** What an action does to an article, so it can be shown before the server answers. */
function patchFor(item: Item, action: EntryAction, pace: ReturnPace): Partial<Item> {
  const now = new Date();
  const kept = isDue(item, now) ? afterKeeping(item, pace, now) : {};
  switch (action) {
    case 'open':
      return { read: true, ...kept };
    case 'keep':
      return kept;
    case 'read':
    case 'unread':
      return { read: action === 'read' };
    case 'star':
    case 'unstar':
      return { starred: action === 'star' };
    case 'save':
    case 'unsave':
      return { saved: action === 'save', backAt: null, timesBack: 0 };
  }
}

/** Shows a change in every list and open article that holds these entries. */
function patchEntries(client: QueryClient, ids: ReadonlySet<number>, patch: Partial<Item>) {
  client.setQueriesData<Pages>({ queryKey: ['entries'] }, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((page) =>
            page.items.some((item) => ids.has(item.id))
              ? {
                  ...page,
                  items: page.items.map((item) =>
                    ids.has(item.id) ? { ...item, ...patch } : item,
                  ),
                }
              : page,
          ),
        }
      : data,
  );
  for (const id of ids)
    client.setQueryData<Detail>(['entry', id], (entry) => (entry ? { ...entry, ...patch } : entry));
}

/**
 * When this tab last changed something. The server tells every tab about every change, this
 * one included, and news of our own change is no news.
 */
let ownChangeAt = -Infinity;
export const noteOwnChange = () => {
  ownChangeAt = performance.now();
};

/** Read, star and save: shown at once, put back if the server says no. */
export function useEntryState(onError: (message: string) => void) {
  const client = useQueryClient();
  return useMutation({
    // Without a connection these wait and are sent when it returns (while the page is open).
    networkMode: 'online',
    mutationFn: ({ item, action }: { item: Item; action: EntryAction }) =>
      api('POST', '/api/entries/state', { ids: [item.id], action }),
    onMutate: ({ item, action }) => {
      noteOwnChange();
      const pace = paceOf(client);
      patchEntries(client, new Set([item.id]), patchFor(item, action, pace));
    },
    onError: (error, { item, action }) => {
      const { read, starred, saved, backAt, timesBack } = item;
      const before = { read, starred, saved, backAt, timesBack };
      const pace = paceOf(client);
      const touched = Object.keys(patchFor(item, action, pace)) as (keyof typeof before)[];
      patchEntries(
        client,
        new Set([item.id]),
        Object.fromEntries(touched.map((key) => [key, before[key]])),
      );
      onError(`That wasn’t saved. ${error.message}`);
    },
    onSettled: () => {
      noteOwnChange();
      void client.invalidateQueries({ queryKey: ['counts'] });
    },
  });
}

/** Reloads everything on screen, after something that may have changed any of it. */
export async function refreshAll(client: QueryClient) {
  noteOwnChange();
  dropLists(client);
  await Promise.all(
    ['entries', 'entry', 'counts', 'library', 'markers', 'tidy'].map((key) =>
      client.invalidateQueries({ queryKey: [key] }),
    ),
  );
}

export const undoLast = () => api<Wire<UndoResult>>('POST', '/api/undo');

export const markAllRead = (list: ListQuery, upTo: number) =>
  api<{ changed: number }>('POST', '/api/mark-read', {
    view: list.view,
    upTo,
    ...(list.q ? { q: list.q } : {}),
  });

/** Listens for news from the server; `onNew` hears about new articles in followed feeds. */
export function useLive(onNew: (feedIds: number[]) => void) {
  const client = useQueryClient();
  useEffect(() => {
    const source = new EventSource('/api/events/stream');
    source.addEventListener('entries', (event) => {
      const { feedIds } = JSON.parse(event.data as string) as { feedIds: number[] };
      void client.invalidateQueries({ queryKey: ['counts'] });
      void client.invalidateQueries({ queryKey: ['library', 'subscriptions'] });
      onNew(feedIds);
    });
    source.addEventListener('state', () => {
      if (performance.now() - ownChangeAt < 3000) return;
      // Another tab or device: refresh the numbers now, and lists the next time they open.
      void client.invalidateQueries({ queryKey: ['counts'] });
      void client.invalidateQueries({ queryKey: ['library'] });
      dropLists(client);
    });
    source.addEventListener('import', (event) => {
      client.setQueryData(['import-progress'], JSON.parse(event.data as string));
      const { status } = JSON.parse(event.data as string) as { status: string };
      if (status === 'done' || status === 'failed') {
        void client.invalidateQueries({ queryKey: ['import'] });
        void client.invalidateQueries({ queryKey: ['library'] });
        void client.invalidateQueries({ queryKey: ['counts'] });
      }
    });
    source.onerror = () => {
      // Closed for good (not just reconnecting) usually means signed out: ask, and follow.
      if (source.readyState === EventSource.CLOSED)
        void client.invalidateQueries({ queryKey: ['me'] });
    };
    return () => {
      source.close();
    };
  }, [client, onNew]);
}
