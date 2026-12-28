'use client';

import { ArrowLeft, Bookmark, Ellipsis, ExternalLink, Star } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { Command } from './commands';
import { FollowSite } from './explore';
import type { Detail, Item } from './data';
import { minutesFor, plural, when } from './format';
import { FeedIcon, Icon, Keys, Menu, MenuItem } from './parts';

interface Props {
  /** What the list already knows, shown while the rest loads. */
  item: Item | undefined;
  detail: Detail | undefined;
  error: Error | null;
  retry: () => void;
  icon: string | null;
  timeZone: string;
  next: Item | null;
  /** Null until the end of the list is known. */
  atEnd: boolean;
  onNext: () => void;
  onBack: () => void;
  command: (id: string) => Command;
  onText: () => void;
  onFollowed: (words: string) => void;
}

export function Article(props: Props) {
  const { item, detail, error, icon, timeZone, next, atEnd, command } = props;
  const [menu, setMenu] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [teaser, setTeaser] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const entry = detail ?? item;
  const id = entry?.id;

  useEffect(() => {
    pane.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
    setRemoved(false);
    setTeaser(false);
    setMenu(false);
  }, [id]);

  const measure = () => {
    const el = pane.current;
    if (!el || !bar.current) return;
    const room = el.scrollHeight - el.clientHeight;
    bar.current.style.transform = `scaleX(${String(room > 0 ? el.scrollTop / room : 0)})`;
  };

  if (!entry) {
    return (
      <main className="article-pane" aria-label="Article">
        <div className="article-tools">
          <button className="quiet" onClick={props.onBack}>
            <Icon of={ArrowLeft} /> Articles
          </button>
        </div>
        {error ? (
          <div className="message" role="alert">
            <h1>We can’t show this article</h1>
            <p>{error.message}</p>
            <button className="primary" onClick={props.retry}>
              Try again
            </button>
          </div>
        ) : (
          <ArticleSkeleton />
        )}
      </main>
    );
  }

  const minutes = minutesFor(entry.wordCount);
  const full = detail?.extractedHtml ?? null;
  const html = full !== null && !teaser ? full : (detail?.contentHtml ?? null);
  const feed = entry.feed.title ?? 'Unknown website';
  return (
    <main className="article-pane" aria-label="Article" ref={pane} onScroll={measure}>
      <div className="article-tools" role="toolbar" aria-label="This article">
        <button className="quiet" onClick={props.onBack}>
          <Icon of={ArrowLeft} /> Articles
        </button>
        <button className="quiet" title="s" onClick={command('star').run}>
          <Star
            size={17}
            strokeWidth={1.6}
            fill={entry.starred ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
          {entry.starred ? 'Starred' : 'Star'}
        </button>
        <button className="quiet" title="b" onClick={command('save').run}>
          <Bookmark
            size={17}
            strokeWidth={1.6}
            fill={entry.saved ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
          {entry.saved ? 'Saved' : 'Save'}
        </button>
        {entry.url && (
          <a
            className="quiet original"
            title="v"
            href={entry.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon of={ExternalLink} /> Original
          </a>
        )}
        <div className="push">
          <Menu label="More" icon={Ellipsis} open={menu} setOpen={setMenu}>
            {['read', 'tags', 'original', 'focus'].map((name) => {
              const c = command(name);
              return c.off ? null : (
                <MenuItem
                  key={name}
                  command={c}
                  onSelect={() => {
                    setMenu(false);
                  }}
                />
              );
            })}
            <hr />
            <MenuItem
              label="Text size and font"
              onSelect={() => {
                setMenu(false);
                props.onText();
              }}
            />
            <MenuItem
              label="What we removed"
              onSelect={() => {
                setMenu(false);
                setRemoved(true);
              }}
            />
          </Menu>
        </div>
        <div className="progress" ref={bar} aria-hidden="true" />
      </div>
      <article className="article" lang={detail?.lang ?? undefined}>
        <header>
          <p className="source">
            <FeedIcon title={feed} icon={icon} /> {feed}
            {detail?.catalogSite && (
              <FollowSite site={detail.catalogSite} name={feed} onFollowed={props.onFollowed} />
            )}
          </p>
          <h1 tabIndex={-1} ref={heading}>
            {entry.title ?? 'Untitled'}
          </h1>
          <p className="byline">
            {entry.author && <span>{entry.author}</span>}
            <span>{when(entry.publishedAt ?? entry.ingestedAt, new Date(), timeZone)}</span>
            {minutes && <span>{minutes} min read</span>}
          </p>
          {detail && detail.tags.length > 0 && (
            <p className="byline">Tagged {detail.tags.map((t) => t.name).join(', ')}</p>
          )}
        </header>
        {removed && detail && (
          <Removed
            detail={detail}
            onClose={() => {
              setRemoved(false);
            }}
          />
        )}
        {full !== null && (
          <p className="which">
            {teaser
              ? 'This is the short version the website sent.'
              : 'We fetched the full article from the website.'}{' '}
            <button
              className="link"
              onClick={() => {
                setTeaser(!teaser);
              }}
            >
              {teaser ? 'Show the full article' : 'Show the short version'}
            </button>
          </p>
        )}
        {detail?.image && html !== null && !html.includes('<img') && (
          <LeadPhoto src={detail.image} />
        )}
        {html !== null ? (
          // Cleaned on the server when it arrived (ADR 0010); nothing else is ever put here.
          <div className="prose" onClick={openOutside} dangerouslySetInnerHTML={{ __html: html }} />
        ) : detail ? (
          <p className="which">
            The website sent only a title.{' '}
            {entry.url && (
              <a href={entry.url} target="_blank" rel="noopener noreferrer">
                Read it there
              </a>
            )}
          </p>
        ) : error ? (
          <div className="which" role="alert">
            {error.message}{' '}
            <button className="link" onClick={props.retry}>
              Try again
            </button>
          </div>
        ) : (
          <ArticleSkeleton body />
        )}
        {(next ?? atEnd) && (
          <footer className="after">
            <button className="next" onClick={props.onNext}>
              <span className="muted">{next ? 'Next article' : 'That was the last one'}</span>
              <strong>{next ? (next.title ?? 'Untitled') : 'Finish'}</strong>
              <Keys of="j" />
            </button>
          </footer>
        )}
      </article>
    </main>
  );
}

/** The photo a website sends beside its text rather than in it. */
function LeadPhoto({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  return broken ? null : (
    <img
      className="lead-photo"
      src={src}
      alt=""
      onError={() => {
        setBroken(true);
      }}
    />
  );
}

/** Links in an article open beside the reader, never instead of it. */
function openOutside(e: MouseEvent) {
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!link || link.getAttribute('href')?.startsWith('#')) return;
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', 'noopener noreferrer');
}

function Removed({ detail, onClose }: { detail: Detail; onClose: () => void }) {
  const r = detail.removalReport;
  const lines = r
    ? [
        r.trackersRemoved > 0 && plural(r.trackersRemoved, 'hidden tracker'),
        r.paramsStripped > 0 &&
          plural(r.paramsStripped, 'tracking code in a link', 'tracking codes in links'),
        r.linksDecloaked > 0 &&
          plural(r.linksDecloaked, 'disguised link', 'disguised links') +
            ', now pointing to the real page',
        r.embedsBlocked > 0 && plural(r.embedsBlocked, 'embedded frame'),
        r.elementsRemoved > 0 && plural(r.elementsRemoved, 'unsafe or hidden part'),
      ].filter((line) => line !== false)
    : [];
  return (
    <div className="removed" role="status">
      {lines.length > 0 ? (
        <>
          <p>We removed this from the article:</p>
          <ul>
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>Nothing had to be removed from this article.</p>
      )}
      <button className="link" onClick={onClose}>
        Hide this
      </button>
    </div>
  );
}

function ArticleSkeleton({ body = false }: { body?: boolean }) {
  return (
    <div className={body ? 'skeleton-text' : 'article skeleton-text'} role="status">
      <span className="sr">Loading the article</span>
      {!body && <b aria-hidden="true" />}
      {['a', 'b', 'c', 'd'].map((k) => (
        <i key={k} aria-hidden="true" />
      ))}
    </div>
  );
}
