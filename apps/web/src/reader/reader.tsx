'use client';

import { CheckCheck, Ellipsis, Menu as MenuIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ReadingChoices } from '../app/settings/reading';
import { api, type Me } from '../lib/api';
import { applyLook } from '../lib/appearance';
import { keepOffline, useOnline } from '../lib/offline';
import { Article } from './article';
import { useShortcuts, type Command } from './commands';
import {
  dropLists,
  listPath,
  markAllRead,
  noteOwnChange,
  prefetchEntry,
  refreshAll,
  undoLast,
  useCounts,
  useEntries,
  useEntry,
  useEntryState,
  useLibrary,
  useLive,
  useMe,
  type Item,
  type Subscription,
} from './data';
import { Discover } from './discover';
import { Done } from './done';
import { ExploreTools } from './explore';
import { Guide } from './guide';
import { minutesFor, plural, when } from './format';
import { EntryList, ListSkeleton } from './list';
import { EditFeed, MoveFeeds, NameDialog, TagsDialog, describeView } from './organize';
import { Help, Palette } from './palette';
import { Dialog, Icon, Keys, Menu, MenuItem, Toast } from './parts';
import { stateOf, usePlace, isExplore, TIDY } from './place';
import { isDue } from './due';
import { AnotherLook } from './returning';
import {
  CheckProblem,
  SearchBox,
  SearchHome,
  SmartFolderDialog,
  useCheck,
  useSettled,
} from './search';
import { Sidebar } from './sidebar';
import { openedToday, recordOpened } from './shelf';
import { Tidy } from './tidy';

type Box =
  | { kind: 'palette' | 'help' | 'move' | 'text' | 'tags' | 'editFeed' | 'newFolder' }
  | { kind: 'rename'; what: 'folder' | 'tag' }
  | { kind: 'smart'; edit: boolean }
  | null;

export function Reader({ welcome }: { welcome: boolean }) {
  const me = useMe();
  useEffect(() => {
    if (me.data) applyLook(me.data.preferences);
  }, [me.data]);
  if (me.isError) {
    return (
      <main className="message" role="alert">
        <h1>We can’t open your library</h1>
        <p>{me.error.message} Everything you starred or saved is safe.</p>
        <button className="primary" onClick={() => void me.refetch()}>
          Try again
        </button>
      </main>
    );
  }
  return <Desk me={me.data} welcome={welcome} />;
}

function Desk({ me, welcome }: { me: Me | undefined; welcome: boolean }) {
  const client = useQueryClient();
  const [place, go] = usePlace();
  const library = useLibrary();
  const counts = useCounts();
  const { view, q, entry: openId } = place;

  const searching = q !== null;
  const state = stateOf(place);
  const timeZone = me?.timezone ?? 'UTC';

  const [selected, setSelected] = useState<number | null>(null);
  const [box, setBox] = useState<Box>(null);
  const [menu, setMenu] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [finished, setFinished] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo: boolean } | null>(
    welcome ? { text: 'Your email is confirmed. Welcome to Colophon.', undo: false } : null,
  );
  const listPane = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  /** Whether Back leads to the list we came from, rather than out of the app. */
  const cameFromList = useRef(false);

  const say = useCallback((text: string, undo = false) => {
    setToast({ text, undo });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      setToast(null);
    }, 6000);
    return () => {
      clearTimeout(timer);
    };
  }, [toast]);

  // ---- The list ----

  const settledSearch = useSettled(q ?? '');
  const check = useCheck(searching ? settledSearch : '');
  const searchReady = searching && settledSearch.trim() !== '' && check.data?.ok === true;
  const list = { view, state, q: searching ? settledSearch : null };
  const tidying = !searching && view === TIDY;
  const entries = useEntries(list, !tidying && (!searching || searchReady));
  const items = useMemo(() => entries.data?.pages.flatMap((p) => p.items) ?? [], [entries.data]);
  const about = describeView(view, library);
  const exploring = !searching && isExplore(view);
  /** Pages that aren't about reading everything: no marker, no "all read", no news. */
  const browsing = exploring || tidying || (!searching && view === 'due');
  const title = searching ? 'Search' : (about.title ?? 'All articles');
  const noFeeds = library.subscriptions?.length === 0;
  const adding =
    openId === null && !searching ? (place.add ?? (noFeeds && view === 'all' ? '' : null)) : null;
  const unread =
    about.kind === 'folder'
      ? counts.data?.folders[about.id]
      : about.kind === 'subscription'
        ? counts.data?.subscriptions[about.id]
        : about.kind === 'smart'
          ? counts.data?.smart[about.id]
          : about.kind === 'all'
            ? counts.data?.total
            : undefined;

  const icons = useMemo(
    () => new Map((library.subscriptions ?? []).map((s) => [s.feedId, s.icon])),
    [library.subscriptions],
  );

  // "You were here last time": the marker as it was when this list was opened.
  const seenUpTo = useSeen(view, !searching && !browsing && about.title !== null, items);

  const followed = useRef(new Set<number>());
  useEffect(() => {
    followed.current = new Set((library.subscriptions ?? []).map((s) => s.feedId));
  }, [library.subscriptions]);
  const empty = useRef(true);
  useEffect(() => {
    empty.current = items.length === 0;
  }, [items]);
  const browsingNow = useRef(false);
  useEffect(() => {
    browsingNow.current = browsing;
  }, [browsing]);
  const onNew = useCallback(
    (feedIds: number[]) => {
      if (browsingNow.current) return;
      if (!feedIds.some((id) => followed.current.has(id)) && followed.current.size > 0) return;
      // Nothing on screen to disturb: just show them. Otherwise offer.
      if (empty.current) void client.invalidateQueries({ queryKey: ['entries'] });
      else setFresh(true);
    },
    [client],
  );
  useLive(onNew);

  // The count is news too: a list that looks empty while something is unread is out of date
  // (feeds just imported, or marked unread on another device). Asked once per new count.
  const emptyButUnread =
    !searching && state === 'unread' && entries.isSuccess && items.length === 0 && !!unread;
  useEffect(() => {
    if (emptyButUnread) void client.invalidateQueries({ queryKey: ['entries'] });
  }, [client, emptyButUnread, counts.dataUpdatedAt]);

  const showFresh = () => {
    setFresh(false);
    setSelected(null);
    void client.resetQueries({ queryKey: ['entries'] });
    listPane.current?.scrollTo(0, 0);
  };

  const online = useOnline();
  const newest = items
    .slice(0, 30)
    .map((i) => i.id)
    .join(' ');
  useEffect(() => {
    if (searching || browsing || newest === '' || !online) return;
    const path = listPath({ view, state, q: null });
    // Once things are quiet, so it never slows down what the reader is looking at.
    const timer = setTimeout(() => void keepOffline(path, newest.split(' ').map(Number)), 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [newest, searching, browsing, online, view, state]);

  // ---- Moving around ----

  const openView = (next: string) => {
    cameFromList.current = false;
    dropLists(client);
    void client.resetQueries({ queryKey: ['entries', next] });
    setSelected(null);
    setDrawer(false);
    setFinished(false);
    setFresh(false);
    setFocusMode(false);
    go({ view: next, show: null, q: null, entry: null });
    listPane.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  };
  const openAdd = (topic: string) => {
    setDrawer(false);
    setFinished(false);
    setSelected(null);
    go({ entry: null, q: null, add: topic });
    listPane.current?.scrollTo(0, 0);
  };
  const openSearch = () => {
    setDrawer(false);
    setFinished(false);
    // Drawn before the next key arrives, so typing straight after "/" loses nothing.
    flushSync(() => {
      if (!searching || openId !== null) go({ view: 'all', show: null, q: q ?? '', entry: null });
    });
    searchBox.current?.focus();
  };
  const showEntry = (id: number) => {
    const already = openId !== null;
    setSelected(id);
    setFinished(false);
    setDrawer(false);
    if (!already) cameFromList.current = true;
    // One step back from any article is the list, however many were read in a row.
    go({ entry: id }, already ? 'replace' : 'push');
  };
  const closeEntry = () => {
    setFocusMode(false);
    if (cameFromList.current) history.back();
    else go({ entry: null }, 'replace');
    cameFromList.current = false;
  };

  const at = items.findIndex((i) => i.id === (openId ?? selected));
  // The open article can leave the list (read, then the list refreshed by an undo or a link
  // from elsewhere); its neighbours are then the ones that arrived just before and after it.
  const [previous, next] =
    at >= 0
      ? [items[at - 1] ?? null, items[at + 1] ?? null]
      : openId === null
        ? [null, null]
        : [items.findLast((i) => i.id > openId) ?? null, items.find((i) => i.id < openId) ?? null];
  const atEnd =
    openId !== null && next === null && entries.data !== undefined && !entries.hasNextPage;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = entries;
  useEffect(() => {
    // Reading straight through needs the next page before the last article.
    if (openId !== null && at >= items.length - 3 && hasNextPage && !isFetchingNextPage)
      void fetchNextPage();
  }, [openId, at, items.length, hasNextPage, isFetchingNextPage, fetchNextPage]);
  useEffect(() => {
    if (openId !== null && next) prefetchEntry(client, next.id);
  }, [client, openId, next]);

  const step = (by: 1 | -1) => {
    if (openId === null) {
      setFinished(false);
      const target = items[at === -1 ? 0 : at + by];
      if (target) setSelected(target.id);
      return;
    }
    const target = by === 1 ? next : previous;
    if (target) showEntry(target.id);
    else if (by === 1 && atEnd) {
      closeEntry();
      if (browsing) return;
      // Articles passed over on the way are still waiting: that isn't caught up.
      const waiting = items.filter((i) => !i.read && i.id !== openId).length;
      if (waiting > 0) {
        say(
          `That was the last one. ${waiting === 1 ? '1 article is' : `${String(waiting)} articles are`} still unread`,
        );
        return;
      }
      setSelected(null);
      setFinished(true);
      listPane.current?.scrollTo(0, 0);
    }
  };

  // ---- The open article ----

  const detail = useEntry(openId);
  const openItem = items.find((i) => i.id === openId);
  const current: Item | undefined =
    openId === null ? items.find((i) => i.id === selected) : (detail.data ?? openItem);
  const entryState = useEntryState(say);
  const change = entryState.mutate;
  const loaded = detail.data;
  const markedOnOpen = useRef<number | null>(null);
  useEffect(() => {
    if (openId === null) markedOnOpen.current = null;
    if (loaded?.id !== openId || markedOnOpen.current === openId) return;
    // Once per opening, so "Mark as unread" while reading isn't undone at once.
    markedOnOpen.current = openId;
    change({ item: loaded, action: 'open' });
    recordOpened({
      id: loaded.id,
      title: loaded.title ?? 'Untitled',
      minutes: minutesFor(loaded.wordCount) ?? 1,
    });
  }, [loaded, openId, change]);

  const flip = (kind: 'star' | 'save' | 'read') => {
    if (!current) return;
    const [action, words] = {
      star: current.starred
        ? (['unstar', 'Star removed'] as const)
        : (['star', 'Starred'] as const),
      save: current.saved
        ? (['unsave', 'Removed from saved'] as const)
        : (['save', 'Saved for later'] as const),
      read: current.read
        ? (['unread', 'Marked as unread'] as const)
        : (['read', 'Marked as read'] as const),
    }[kind];
    change(
      { item: current, action },
      {
        onSuccess: () => {
          say(words, true);
        },
      },
    );
  };

  const pace = me?.preferences.returning ?? 'usual';
  const keep = (item: Item) => {
    change(
      { item, action: 'keep' },
      {
        onSuccess: () => {
          say('Kept', true);
        },
      },
    );
  };
  const letGo = (item: Item) => {
    change(
      { item, action: 'unsave' },
      {
        onSuccess: () => {
          say('Removed from saved', true);
        },
      },
    );
  };

  const undo = async () => {
    try {
      const { undone } = await undoLast();
      await refreshAll(client);
      setFinished(false);
      say(
        undone
          ? `Undone: ${undone.label.charAt(0).toLowerCase()}${undone.label.slice(1)}`
          : 'Nothing to undo',
      );
    } catch (error) {
      say(error instanceof Error ? error.message : 'That couldn’t be undone.');
    }
  };

  const readAll = async () => {
    const newest = Math.max(...items.map((i) => i.id));
    if (items.length === 0) return;
    try {
      noteOwnChange();
      const { changed } = await markAllRead(list, newest);
      await refreshAll(client);
      setSelected(null);
      listPane.current?.scrollTo(0, 0);
      say(
        changed === 0 ? 'Nothing was unread' : `Marked ${plural(changed, 'article')} as read`,
        changed > 0,
      );
    } catch (error) {
      say(error instanceof Error ? error.message : 'That didn’t work.');
    }
  };

  /** Deletes something undoable and says so. */
  const remove = async (path: `/api/${string}`, done: string) => {
    try {
      await api('DELETE', path);
      openView('all');
      await refreshAll(client);
      say(done, true);
    } catch (error) {
      say(error instanceof Error ? error.message : 'That didn’t work.');
    }
  };

  // ---- One registry for keys, menus, the command menu and the shortcut list ----

  const { feed, folder, tag, smart } = searching
    ? { feed: undefined, folder: undefined, tag: undefined, smart: undefined }
    : about;
  const canReadAll = !browsing && items.some((i) => !i.read);
  const commands: Command[] = [
    {
      id: 'next',
      label: 'Next article',
      key: 'j',
      group: 'Moving around',
      run: () => {
        step(1);
      },
    },
    {
      id: 'prev',
      label: 'Previous article',
      key: 'k',
      group: 'Moving around',
      run: () => {
        step(-1);
      },
    },
    {
      id: 'open',
      label: 'Open the article',
      key: 'Enter',
      group: 'Moving around',
      off: openId !== null || selected === null,
      run: () => {
        if (selected !== null) showEntry(selected);
      },
    },
    {
      id: 'back',
      label: 'Back to the list',
      key: 'Escape',
      group: 'Moving around',
      off: openId === null && !drawer,
      run: () => {
        if (drawer) setDrawer(false);
        else if (focusMode) setFocusMode(false);
        else closeEntry();
      },
    },
    { id: 'search', label: 'Search', key: '/', group: 'Moving around', run: openSearch },
    {
      id: 'go-all',
      label: 'Go to all articles',
      key: 'g a',
      group: 'Moving around',
      run: () => {
        openView('all');
      },
    },
    {
      id: 'go-explore',
      label: 'Go to Explore',
      key: 'g e',
      group: 'Moving around',
      run: () => {
        openView('explore');
      },
    },
    {
      id: 'go-starred',
      label: 'Go to starred',
      key: 'g s',
      group: 'Moving around',
      run: () => {
        openView('starred');
      },
    },
    {
      id: 'go-saved',
      label: 'Go to saved',
      key: 'g l',
      group: 'Moving around',
      run: () => {
        openView('saved');
      },
    },
    {
      id: 'go-due',
      label: 'Go to Worth another look',
      key: 'g w',
      group: 'Moving around',
      off: pace === 'never',
      run: () => {
        openView('due');
      },
    },
    {
      id: 'keep',
      label: 'Keep for another look later',
      key: 'l',
      group: 'This article',
      off: !current || !isDue(current, new Date()),
      run: () => {
        if (current) keep(current);
      },
    },
    {
      id: 'star',
      label: current?.starred ? 'Remove the star' : 'Star',
      key: 's',
      group: 'This article',
      off: !current,
      run: () => {
        flip('star');
      },
    },
    {
      id: 'save',
      label: current?.saved ? 'Remove from saved' : 'Save for later',
      key: 'b',
      group: 'This article',
      off: !current,
      run: () => {
        flip('save');
      },
    },
    {
      id: 'read',
      label: current?.read ? 'Mark as unread' : 'Mark as read',
      key: 'm',
      group: 'This article',
      off: !current,
      run: () => {
        flip('read');
      },
    },
    {
      id: 'original',
      label: 'Open the original page',
      key: 'v',
      group: 'This article',
      off: !current?.url,
      run: () => {
        if (current?.url) window.open(current.url, '_blank', 'noopener,noreferrer');
      },
    },
    {
      id: 'tags',
      label: 'Add or remove tags',
      key: 't',
      group: 'This article',
      // Tags are for articles of one's own: followed, starred or saved.
      off: !loaded || (loaded.feed.subscriptionId === null && !loaded.starred && !loaded.saved),
      run: () => {
        setBox({ kind: 'tags' });
      },
    },
    {
      id: 'focus',
      label: focusMode ? 'Leave focus mode' : 'Focus mode',
      key: 'f',
      group: 'This article',
      off: openId === null,
      run: () => {
        setFocusMode(!focusMode);
      },
    },
    {
      id: 'read-all',
      label: 'Mark all as read',
      key: 'Shift A',
      group: 'Everything',
      off: !canReadAll,
      run: () => void readAll(),
    },
    { id: 'undo', label: 'Undo', key: 'u', group: 'Everything', run: () => void undo() },
    {
      id: 'add',
      label: 'Add a feed',
      key: 'a',
      group: 'Everything',
      run: () => {
        openAdd('');
      },
    },
    {
      id: 'tidy',
      label: 'Tidy up your feeds',
      key: 'g t',
      group: 'Everything',
      off: noFeeds,
      run: () => {
        openView(TIDY);
      },
    },
    {
      id: 'new-folder',
      label: 'New folder',
      group: 'Everything',
      run: () => {
        setBox({ kind: 'newFolder' });
      },
    },
    {
      id: 'move',
      label: 'Import or export feeds',
      group: 'Everything',
      run: () => {
        setBox({ kind: 'move' });
      },
    },
    {
      id: 'text',
      label: 'Text size and font',
      group: 'Everything',
      run: () => {
        setBox({ kind: 'text' });
      },
    },
    {
      id: 'palette',
      label: 'Command menu',
      key: 'Ctrl K',
      group: 'Everything',
      run: () => {
        setBox({ kind: 'palette' });
      },
    },
    {
      id: 'help',
      label: 'Keyboard shortcuts',
      key: '?',
      group: 'Everything',
      run: () => {
        setBox({ kind: 'help' });
      },
    },
  ];
  const command = (id: string): Command => {
    const found = commands.find((c) => c.id === id);
    if (!found) throw new Error(`No command called ${id}`);
    return found;
  };
  const places: Command[] = [
    ...library.folders.map((f) => ({
      id: f.id,
      label: f.name,
      group: 'Folder',
      run: () => {
        openView(`folder:${f.id}`);
      },
    })),
    ...library.smart.map((s) => ({
      id: s.id,
      label: s.name,
      group: 'Smart folder',
      run: () => {
        openView(`smart:${s.id}`);
      },
    })),
    ...(library.subscriptions ?? []).map((s) => ({
      id: s.id,
      label: s.title,
      group: 'Feed',
      run: () => {
        openView(`subscription:${s.id}`);
      },
    })),
    ...library.tags.map((t) => ({
      id: t.id,
      label: t.name,
      group: 'Tag',
      run: () => {
        openView(`tag:${t.id}`);
      },
    })),
  ];
  useShortcuts(commands, box !== null || menu);

  useEffect(() => {
    document.title =
      openId !== null && current?.title ? `${current.title} · Colophon` : `${title} · Colophon`;
  }, [openId, current?.title, title]);
  useEffect(() => {
    // Without this, a refresh would welcome them again.
    if (welcome) history.replaceState(null, '', '/');
  }, [welcome]);

  const close = () => {
    setBox(null);
  };
  const closeMenu = () => {
    setMenu(false);
  };
  const usesTabs = !searching && /^(?:all|folder|subscription|smart)$/.test(about.kind);
  /** Feeds in this view that have never been fetched, so "caught up" would be untrue. */
  const onTheWay = (library.subscriptions ?? []).some(
    (s) =>
      s.lastSuccessAt === null &&
      s.health === 'active' &&
      s.lastErrorClass === null &&
      (about.kind === 'all' ||
        (about.kind === 'folder' && s.folderId === about.id) ||
        (about.kind === 'subscription' && s.id === about.id)),
  );
  const caughtUp =
    !searching &&
    usesTabs &&
    state === 'unread' &&
    (finished || (entries.isSuccess && items.length === 0));

  return (
    <div className="app" data-focus={focusMode || undefined}>
      <Sidebar
        library={library}
        counts={counts.data}
        view={searching || adding !== null ? null : view}
        adding={adding !== null}
        open={drawer}
        openView={openView}
        back={pace === 'never' ? 0 : (counts.data?.due ?? 0)}
        onSearch={openSearch}
        onAdd={command('add').run}
        onHelp={command('help').run}
      />
      {drawer && (
        <button
          className="scrim"
          aria-label="Close the menu"
          onClick={() => {
            setDrawer(false);
          }}
        />
      )}
      <section
        className="list-pane"
        data-wide={adding !== null || (searching && q.trim() === '') || undefined}
        ref={listPane}
        aria-label={adding === null ? title : 'Add feeds'}
        inert={openId !== null}
      >
        <header className="list-head">
          <button
            className="quiet menu-button"
            onClick={() => {
              setDrawer(true);
            }}
          >
            <Icon of={MenuIcon} /> Menu
          </button>
          <h1 tabIndex={-1} ref={heading}>
            {adding === null ? title : noFeeds ? 'What do you like to read?' : 'Add feeds'}
          </h1>
          {searching ? (
            <SearchBox
              box={searchBox}
              value={q}
              onType={(text) => {
                setSelected(null);
                go({ q: text }, 'replace');
              }}
              onEnter={() => {
                if (items[0]) setSelected(items[0].id);
              }}
              onLeave={() => {
                openView('all');
              }}
              status={
                q.trim() === '' ? null : check.data?.ok === false ? (
                  <CheckProblem text={settledSearch} check={check.data} />
                ) : entries.isSuccess && searchReady ? (
                  <>
                    <span className="muted">
                      {items.length === 0
                        ? 'Nothing matches'
                        : `${plural(items.length, 'article')}${entries.hasNextPage ? ' so far' : ''}`}
                      {entries.data.pages[0]?.fuzzy && ', close matches only'}
                    </span>
                    <button
                      className="quiet"
                      onClick={() => {
                        setBox({ kind: 'smart', edit: false });
                      }}
                    >
                      Save as a smart folder
                    </button>
                  </>
                ) : (
                  <span className="muted">Searching…</span>
                )
              }
            />
          ) : adding !== null ? (
            <p className="muted">Pick as many as you like. You can change them any time.</p>
          ) : exploring ? (
            <ExploreTools
              topic={about.id}
              onTopic={(topic) => {
                openView(topic === '' ? 'explore' : `explore:${topic}`);
              }}
              onRefresh={showFresh}
            />
          ) : tidying ? (
            <p className="muted tidy-intro">
              Fewer feeds, and more of what you really read. Nothing changes unless you say so.
            </p>
          ) : (
            <div className="list-tools">
              {view === 'due' && (
                <p className="muted">
                  You saved these a while ago. Keep one and it comes back later, or let it go.
                </p>
              )}
              {usesTabs && (
                <p className="muted">
                  {noFeeds || unread === undefined
                    ? ''
                    : unread === 0
                      ? 'Nothing unread'
                      : `${unread >= 1000 && about.kind === 'smart' ? '999+' : unread.toLocaleString('en')} unread`}
                </p>
              )}
              {usesTabs && !noFeeds && (
                <>
                  <button
                    className="tab"
                    aria-pressed={state === 'unread'}
                    onClick={() => {
                      setSelected(null);
                      setFinished(false);
                      go({ show: null, entry: null });
                    }}
                  >
                    Unread
                  </button>
                  <button
                    className="tab"
                    aria-pressed={state === 'all'}
                    onClick={() => {
                      setSelected(null);
                      setFinished(false);
                      go({ show: 'all', entry: null });
                    }}
                  >
                    All
                  </button>
                </>
              )}
              <div className="push list-actions">
                {canReadAll && usesTabs && (
                  <button
                    className="quiet read-all"
                    title="Shift A"
                    onClick={command('read-all').run}
                  >
                    <Icon of={CheckCheck} /> Mark all as read
                  </button>
                )}
                <Menu label="More" icon={Ellipsis} open={menu} setOpen={setMenu}>
                  <MenuItem command={command('undo')} onSelect={closeMenu} />
                  <MenuItem command={command('new-folder')} onSelect={closeMenu} />
                  <MenuItem command={command('move')} onSelect={closeMenu} />
                  <MenuItem command={command('tidy')} onSelect={closeMenu} />
                  {(feed ?? folder ?? tag ?? smart) && <hr />}
                  {feed && (
                    <>
                      <MenuItem
                        label="Name and folder"
                        onSelect={() => {
                          closeMenu();
                          setBox({ kind: 'editFeed' });
                        }}
                      />
                      <MenuItem
                        label="Stop following"
                        onSelect={() => {
                          closeMenu();
                          void remove(
                            `/api/subscriptions/${feed.id}`,
                            `Stopped following ${feed.title}`,
                          );
                        }}
                      />
                    </>
                  )}
                  {folder && (
                    <>
                      <MenuItem
                        label="Rename folder"
                        onSelect={() => {
                          closeMenu();
                          setBox({ kind: 'rename', what: 'folder' });
                        }}
                      />
                      <MenuItem
                        label="Delete folder, keep its feeds"
                        onSelect={() => {
                          closeMenu();
                          void remove(
                            `/api/folders/${folder.id}`,
                            `Deleted the folder ${folder.name}`,
                          );
                        }}
                      />
                    </>
                  )}
                  {tag && (
                    <>
                      <MenuItem
                        label="Rename tag"
                        onSelect={() => {
                          closeMenu();
                          setBox({ kind: 'rename', what: 'tag' });
                        }}
                      />
                      <MenuItem
                        label="Delete tag"
                        onSelect={() => {
                          closeMenu();
                          void remove(`/api/tags/${tag.id}`, `Deleted the tag ${tag.name}`);
                        }}
                      />
                    </>
                  )}
                  {smart && (
                    <>
                      <MenuItem
                        label="Edit smart folder"
                        onSelect={() => {
                          closeMenu();
                          setBox({ kind: 'smart', edit: true });
                        }}
                      />
                      <MenuItem
                        label="Delete smart folder"
                        onSelect={() => {
                          closeMenu();
                          void remove(
                            `/api/smart-folders/${smart.id}`,
                            `Deleted the smart folder ${smart.name}`,
                          );
                        }}
                      />
                    </>
                  )}
                  <hr />
                  <MenuItem command={command('palette')} onSelect={closeMenu} />
                </Menu>
              </div>
            </div>
          )}
        </header>
        <div className="list-body">
          {fresh && adding === null && (
            <button className="fresh" onClick={showFresh}>
              New articles have arrived. Show them
            </button>
          )}
          {!online && (
            <p className="offline" role="status">
              You’re offline. Articles kept on this device still open, and what you star, save or
              read is sent when you’re back.
            </p>
          )}
          {me &&
            !me.preferences.guideSeen &&
            !searching &&
            !browsing &&
            adding === null &&
            !noFeeds &&
            library.subscriptions && (
              <Guide
                me={me}
                onShortcuts={() => {
                  setBox({ kind: 'help' });
                }}
              />
            )}
          {feed && adding === null && (
            <FeedHealth feed={feed} timeZone={timeZone} onRetried={say} />
          )}
          {library.error && !library.subscriptions ? (
            <Trouble message={library.error.message} retry={() => void refreshAll(client)} />
          ) : adding !== null ? (
            <Discover
              topic={adding}
              first={noFeeds}
              folders={library.folders}
              folderId={folder?.id ?? null}
              openTopic={openAdd}
              stay={() => {
                go({ add: adding }, 'replace');
              }}
              onFollowed={(words) => {
                openView('all');
                say(words, true);
              }}
              onAdded={(s) => {
                openView('all');
                say(`Following ${s.title}`, true);
              }}
            />
          ) : searching && q.trim() === '' ? (
            <SearchHome
              use={(text) => {
                go({ q: text }, 'replace');
                searchBox.current?.focus();
              }}
            />
          ) : tidying ? (
            <Tidy
              library={library}
              timeZone={timeZone}
              openFeed={(id) => {
                openView(`subscription:${id}`);
              }}
              say={say}
            />
          ) : searching && !searchReady ? null : entries.isError ? (
            <Trouble message={entries.error.message} retry={() => void entries.refetch()} />
          ) : entries.isPending ||
            !library.subscriptions ||
            (emptyButUnread && entries.isFetching) ? (
            <ListSkeleton />
          ) : caughtUp && !finished && onTheWay ? (
            <div className="message" role="status">
              <h2>Your articles are on their way</h2>
              <p>We’re fetching these websites for the first time. It usually takes a minute.</p>
            </div>
          ) : caughtUp ? (
            <Done
              what={about.kind === 'all' ? 'everything' : title}
              books={openedToday()}
              hasSaved={(counts.data?.saved ?? 0) > 0}
              onOpen={showEntry}
              onSaved={() => {
                openView('saved');
              }}
              onShowRead={() => {
                setFinished(false);
                go({ show: 'all', entry: null });
              }}
            />
          ) : exploring && items.length === 0 ? (
            <div className="message">
              <h2>Nothing new here right now</h2>
              <p>
                You’ve seen it all, or follow every website in this topic. New articles arrive all
                day.
              </p>
            </div>
          ) : items.length === 0 ? (
            <Nothing kind={searching ? 'search' : about.kind} />
          ) : (
            <EntryList
              key={`${view} ${state} ${settledSearch}`}
              items={items}
              scroller={listPane}
              selected={openId === null ? selected : null}
              seenUpTo={seenUpTo}
              icons={icons}
              timeZone={timeZone}
              onOpen={(item) => {
                showEntry(item.id);
              }}
              {...(view === 'due' && !searching
                ? {
                    under: (item: Item) => (
                      <AnotherLook
                        item={item}
                        pace={pace}
                        onKeep={() => {
                          keep(item);
                        }}
                        onRead={() => {
                          showEntry(item.id);
                        }}
                        onLetGo={() => {
                          letGo(item);
                        }}
                      />
                    ),
                  }
                : {})}
              more={{
                has: hasNextPage,
                loading: isFetchingNextPage,
                load: () => void fetchNextPage(),
              }}
            />
          )}
        </div>
      </section>
      {openId !== null && (
        <Article
          item={openItem}
          detail={detail.data}
          error={detail.error}
          retry={() => void detail.refetch()}
          icon={current ? (icons.get(current.feed.id) ?? current.feed.icon ?? null) : null}
          onFollowed={(words) => {
            say(words, true);
          }}
          timeZone={timeZone}
          next={next}
          atEnd={atEnd}
          onNext={() => {
            step(1);
          }}
          onBack={closeEntry}
          command={command}
          onText={command('text').run}
        />
      )}

      {box?.kind === 'palette' && (
        <Palette
          commands={[...commands.filter((c) => c.id !== 'palette'), ...places]}
          onClose={close}
        />
      )}
      {box?.kind === 'help' && <Help commands={commands} onClose={close} />}
      {box?.kind === 'move' && (
        <Dialog title="Import or export feeds" onClose={close}>
          <MoveFeeds />
        </Dialog>
      )}
      {box?.kind === 'text' && me && (
        <Dialog title="Text size and font" onClose={close}>
          <ReadingChoices me={me} />
        </Dialog>
      )}
      {box?.kind === 'tags' && loaded && (
        <TagsDialog entry={loaded} tags={library.tags} onClose={close} />
      )}
      {box?.kind === 'editFeed' && feed && (
        <EditFeed feed={feed} folders={library.folders} onClose={close} />
      )}
      {box?.kind === 'newFolder' && (
        <NameDialog
          title="New folder"
          label="Name"
          action="Create folder"
          onClose={close}
          run={(name) => api('POST', '/api/folders', { name })}
        />
      )}
      {box?.kind === 'rename' && (folder ?? tag) && (
        <NameDialog
          title={box.what === 'folder' ? 'Rename folder' : 'Rename tag'}
          label="Name"
          value={folder?.name ?? tag?.name ?? ''}
          action="Rename"
          onClose={close}
          run={(name) =>
            api('PATCH', folder ? `/api/folders/${folder.id}` : `/api/tags/${tag?.id ?? ''}`, {
              name,
            })
          }
        />
      )}
      {box?.kind === 'smart' && (
        <SmartFolderDialog
          folder={box.edit ? (smart ?? null) : null}
          query={box.edit ? (smart?.query ?? '') : (q ?? '')}
          onSaved={(s) => {
            openView(`smart:${s.id}`);
            say(`Saved the smart folder ${s.name}`, true);
          }}
          onClose={close}
        />
      )}
      <Toast toast={toast} undo={() => void undo()} />
    </div>
  );
}

/** The view's marker from last time, then moved up to what is on screen now. */
function useSeen(view: string, ready: boolean, items: Item[]): number | null {
  const [seen, setSeen] = useState<{ view: string; upTo: number | null } | null>(null);
  const newest = items.length > 0 ? Math.max(...items.map((i) => i.id)) : null;
  useEffect(() => {
    if (!ready || newest === null || seen?.view === view) return;
    const stay = { current: true };
    void (async () => {
      try {
        const { markers } = await api<{ markers: Record<string, number> }>('GET', '/api/markers');
        if (!stay.current) return;
        setSeen({ view, upTo: markers[view] ?? null });
        noteOwnChange();
        await api('PUT', `/api/markers/${view}`, { entryId: newest });
      } catch {
        // Only a convenience: the list works without it.
      }
    })();
    return () => {
      stay.current = false;
    };
  }, [ready, newest, view, seen?.view]);
  return seen?.view === view ? seen.upTo : null;
}

function Trouble({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="message" role="alert">
      <h2>We can’t load your articles</h2>
      <p>{message} Everything you starred or saved is safe.</p>
      <button className="primary" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

function Nothing({ kind }: { kind: string }) {
  const [title, text] =
    {
      starred: ['Nothing starred yet', 'Star an article to keep it here for good.'] as const,
      saved: ['Nothing saved yet', 'Save an article to read it later.'] as const,
      due: [
        'Nothing to look at again',
        'Articles you save come back here after a few days, so they aren’t forgotten.',
      ] as const,
      tag: ['No articles with this tag', 'Add it to an article from its More menu.'] as const,
      search: ['Nothing matches', 'Try fewer words, or leave out a filter.'] as const,
    }[kind] ?? (['No articles yet', 'New ones appear here by themselves.'] as const);
  const key = { starred: 's', saved: 'b', tag: 't' }[kind];
  return (
    <div className="message">
      <h2>{title}</h2>
      <p>
        {text}{' '}
        {key && (
          <>
            The key is <Keys of={key} />.
          </>
        )}
      </p>
    </div>
  );
}

/** Says when a website has stopped answering, and lets the reader ask again. */
function FeedHealth({
  feed,
  timeZone,
  onRetried,
}: {
  feed: Subscription;
  timeZone: string;
  onRetried: (text: string) => void;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (feed.health === 'active') return null;
  const since = feed.lastSuccessAt
    ? ` since ${when(feed.lastSuccessAt, new Date(), timeZone)}`
    : '';
  return (
    <div className="notice" role="status">
      <p>
        <strong>
          {feed.health === 'dead'
            ? 'This website has stopped answering'
            : 'This website isn’t answering'}
          {since}.
        </strong>
      </p>
      <p className="muted">
        {feed.health === 'dead'
          ? 'We’ve stopped asking. Nothing you have is lost.'
          : 'We’ll keep trying, and nothing you have is lost.'}{' '}
        <button
          className="link"
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            void api('POST', `/api/subscriptions/${feed.id}/retry`)
              .then(() => {
                onRetried('Asking the website again now');
                return client.invalidateQueries({ queryKey: ['library'] });
              })
              .catch((error: unknown) => {
                onRetried(error instanceof Error ? error.message : 'That didn’t work.');
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          Try now
        </button>
      </p>
    </div>
  );
}
