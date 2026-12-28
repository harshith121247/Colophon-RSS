'use client';

import { useVirtualizer } from '@tanstack/react-virtual';
import { Bookmark, Star } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Item } from './data';
import { when } from './format';
import { FeedIcon } from './parts';

interface Props {
  items: Item[];
  scroller: RefObject<HTMLElement | null>;
  selected: number | null;
  /** Articles up to this one were there the last time this list was open. */
  seenUpTo: number | null;
  icons: ReadonlyMap<number, string | null>;
  timeZone: string;
  onOpen: (item: Item) => void;
  /** Shown under an article's row. */
  under?: (item: Item) => ReactNode;
  more: { has: boolean; loading: boolean; load: () => void };
}

/** The articles. Only the rows on screen exist, so a list of thousands stays quick. */
export function EntryList(props: Props) {
  const { items, scroller, selected, seenUpTo, more } = props;
  const top = useRef<HTMLOListElement>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    setMargin(top.current?.offsetTop ?? 0);
  }, []);
  const rows = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 128,
    getItemKey: (i) => items[i]?.id ?? i,
    overscan: 6,
    scrollMargin: margin,
  });
  const visible = rows.getVirtualItems();

  const last = visible.at(-1)?.index ?? 0;
  useEffect(() => {
    if (more.has && !more.loading && last >= items.length - 10) more.load();
  }, [last, items.length, more]);

  const at = selected === null ? -1 : items.findIndex((i) => i.id === selected);
  useEffect(() => {
    if (at < 0) return;
    rows.scrollToIndex(at, { align: 'auto' });
    // The row may only exist after that scroll, so the focus follows a moment later.
    const frame = requestAnimationFrame(() => {
      document.getElementById(`entry-${String(selected)}`)?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
    // `rows` is a new object on every scroll; only a new selection should move the page.
  }, [at, selected]);

  // The first article already seen last time, unless that is the very first one.
  const seenFrom = seenUpTo === null ? -1 : items.findIndex((i) => i.id <= seenUpTo);

  return (
    <ol className="rows" ref={top} style={{ height: rows.getTotalSize() }}>
      {visible.map((row) => {
        const item = items[row.index];
        if (!item) return null;
        return (
          <li
            key={row.key}
            ref={rows.measureElement}
            data-index={row.index}
            aria-setsize={more.has ? -1 : items.length}
            aria-posinset={row.index + 1}
            style={{ transform: `translateY(${String(row.start - margin)}px)` }}
          >
            {row.index === seenFrom && row.index > 0 && (
              <p className="seen">You were here last time</p>
            )}
            <Row {...props} item={item} />
            {props.under?.(item)}
          </li>
        );
      })}
    </ol>
  );
}

function Row({ item, selected, icons, timeZone, onOpen }: Props & { item: Item }) {
  const feed = item.feed.title ?? 'Unknown website';
  const icon = icons.get(item.feed.id) ?? item.feed.icon ?? null;
  return (
    <button
      id={`entry-${String(item.id)}`}
      className="row"
      data-unread={!item.read || undefined}
      data-selected={item.id === selected || undefined}
      onClick={() => {
        onOpen(item);
      }}
    >
      <span className="row-title">
        {!item.read && <span className="sr">Unread. </span>}
        {item.title ?? 'Untitled'}
      </span>
      <span className="row-source">
        <FeedIcon title={feed} icon={icon} />
        <span className="row-feed">{feed}</span>
        <span>{when(item.publishedAt ?? item.ingestedAt, new Date(), timeZone)}</span>
        {item.starred && (
          <span className="row-mark">
            <Star size={13} strokeWidth={1.6} fill="currentColor" aria-hidden="true" /> Starred
          </span>
        )}
        {item.saved && (
          <span className="row-mark">
            <Bookmark size={13} strokeWidth={1.6} fill="currentColor" aria-hidden="true" /> Saved
          </span>
        )}
      </span>
      {item.excerpt !== '' && <span className="row-summary">{item.excerpt}</span>}
      <Thumb src={item.image} title={feed} icon={icon} />
    </button>
  );
}

/** The article's photo, or its website's icon when there is none (or it won't load). */
function Thumb({ src, title, icon }: { src: string | null; title: string; icon: string | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (src === null || src === broken) {
    return (
      <span className="thumb thumb-icon" aria-hidden="true">
        {icon && <img className="thumb-wash" src={icon} alt="" loading="lazy" />}
        <FeedIcon title={title} icon={icon} />
      </span>
    );
  }
  return (
    <img
      className="thumb"
      src={src}
      alt=""
      loading="lazy"
      onError={() => {
        setBroken(src);
      }}
    />
  );
}

export function ListSkeleton() {
  return (
    <div className="skeleton" role="status">
      <span className="sr">Loading your articles</span>
      {['a', 'b', 'c', 'd', 'e'].map((k) => (
        <div key={k} aria-hidden="true">
          <b />
          <i />
          <i />
        </div>
      ))}
    </div>
  );
}
