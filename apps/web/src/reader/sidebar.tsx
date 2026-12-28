'use client';

import {
  Bookmark,
  ChevronDown,
  CircleHelp,
  Compass,
  History,
  ListFilter,
  Newspaper,
  Plus,
  Search,
  Settings,
  Star,
  Tag,
} from 'lucide-react';
import Link from 'next/link';
import type { Counts } from '@colophon/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Wordmark } from '../components/wordmark';
import type { Folder, Library, Subscription } from './data';
import { countLabel } from './format';
import { FeedIcon, Icon } from './parts';

/** Which folders are closed is a matter of this screen, so it stays on this device. */
const CLOSED = 'colophon.closed-folders';
function closedFolders(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(CLOSED) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
function rememberClosed(ids: string[]) {
  try {
    localStorage.setItem(CLOSED, JSON.stringify(ids.slice(-500)));
  } catch {
    // Private windows may refuse storage; folders are simply open next time.
  }
}

interface Props {
  library: Library;
  counts: Counts | undefined;
  /** The open view, or null while searching. */
  view: string | null;
  adding: boolean;
  /** On narrow screens the sidebar is a drawer. */
  open: boolean;
  openView: (view: string) => void;
  /** Saved articles back for another look; 0 when the reader turned that off. */
  back: number;
  onSearch: () => void;
  onAdd: () => void;
  onHelp: () => void;
}

export function Sidebar({
  library,
  counts,
  view,
  adding,
  open,
  openView,
  back,
  onSearch,
  onAdd,
  onHelp,
}: Props) {
  const { subscriptions = [], folders, tags, smart } = library;
  const item = (
    key: string,
    label: string,
    icon: ReactNode,
    count = 0,
    note?: string,
    counted = 'unread',
  ) => (
    <button
      className="side-item"
      aria-current={view === key || view?.startsWith(`${key}:`) ? 'page' : undefined}
      onClick={() => {
        openView(key);
      }}
    >
      {icon}
      <span className="side-label">{label}</span>
      {note && <span className="side-note">{note}</span>}
      {count > 0 && (
        <span className="num side-count">
          {countLabel(count)}
          <span className="sr"> {counted}</span>
        </span>
      )}
    </button>
  );
  const row = (...args: Parameters<typeof item>) => <li key={args[0]}>{item(...args)}</li>;
  const feed = (s: Subscription) =>
    row(
      `subscription:${s.id}`,
      s.title,
      <FeedIcon title={s.title} icon={s.icon} />,
      counts?.subscriptions[s.id],
      s.health === 'dead' ? 'stopped' : undefined,
    );
  const loose = subscriptions.filter((s) => s.folderId === null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setClosed(new Set(closedFolders()));
  }, []);
  const toggle = (id: string) => {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    setClosed(next);
    rememberClosed([...next]);
  };
  const inFolder = (f: Folder, nested: boolean) => {
    const isOpen = !closed.has(f.id);
    return (
      <ul key={f.id} className={nested ? 'side-nested' : undefined} aria-label={f.name}>
        <li className="side-folder">
          <button
            className="side-toggle"
            aria-expanded={isOpen}
            aria-label={`Show what’s in ${f.name}`}
            title={isOpen ? 'Close folder' : 'Open folder'}
            onClick={() => {
              toggle(f.id);
            }}
          >
            <Icon of={ChevronDown} />
          </button>
          {item(`folder:${f.id}`, f.name, null, counts?.folders[f.id])}
        </li>
        {isOpen && subscriptions.filter((s) => s.folderId === f.id).map(feed)}
        {isOpen &&
          folders
            .filter((child) => child.parentId === f.id)
            .map((child) => <li key={child.id}>{inFolder(child, true)}</li>)}
      </ul>
    );
  };

  return (
    <nav className="sidebar" data-open={open || undefined} aria-label="Your feeds">
      <p className="brand">
        <Wordmark />
      </p>
      <div className="side-actions">
        <button className="side-item" onClick={onSearch}>
          <Icon of={Search} /> Search
        </button>
        <button className="side-item" aria-current={adding ? 'page' : undefined} onClick={onAdd}>
          <Icon of={Plus} /> Add feeds
        </button>
      </div>
      <div className="side-scroll">
        <ul>
          {row('all', 'All articles', <Icon of={Newspaper} />, counts?.total)}
          {row('explore', 'Explore', <Icon of={Compass} />)}
          {row('starred', 'Starred', <Icon of={Star} />)}
          {row('saved', 'Saved', <Icon of={Bookmark} />)}
          {(back > 0 || view === 'due') &&
            row('due', 'Worth another look', <Icon of={History} />, back, undefined, 'waiting')}
        </ul>
        {subscriptions.length + folders.length > 0 && <h2 className="side-title">Feeds</h2>}
        {folders.filter((f) => f.parentId === null).map((f) => inFolder(f, false))}
        {loose.length > 0 && <ul aria-label="Feeds not in a folder">{loose.map(feed)}</ul>}
        {smart.length > 0 && (
          <>
            <h2 className="side-title">Smart folders</h2>
            <ul>
              {smart.map((s) =>
                row(`smart:${s.id}`, s.name, <Icon of={ListFilter} />, counts?.smart[s.id]),
              )}
            </ul>
          </>
        )}
        {tags.length > 0 && (
          <>
            <h2 className="side-title">Tags</h2>
            <ul>{tags.map((t) => row(`tag:${t.id}`, t.name, <Icon of={Tag} />))}</ul>
          </>
        )}
      </div>
      <div className="side-foot">
        <button className="side-item" onClick={onHelp}>
          <Icon of={CircleHelp} /> Shortcuts
        </button>
        <Link className="side-item" href="/settings">
          <Icon of={Settings} /> Settings
        </Link>
      </div>
    </nav>
  );
}
