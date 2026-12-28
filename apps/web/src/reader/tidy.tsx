'use client';

import type { ReadingByFeed } from '@colophon/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderInput } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, type Wire } from '../lib/api';
import { noteOwnChange, refreshAll, type Folder, type Library, type Subscription } from './data';
import { plural, when } from './format';
import { FeedIcon, Menu, MenuItem } from './parts';

type Reading = Wire<ReadingByFeed>['feeds'][number];
interface Line {
  feed: Subscription;
  reading: Reading;
}

/** Why a feed is on the list, in the reader's own numbers. */
function why({ received, opened, reason }: Reading): string {
  if (reason === 'stopped') return 'This website has stopped answering.';
  return `${plural(received, 'article')} in the last 3 months. You opened ${opened === 0 ? 'none' : String(opened)}.`;
}

/** Feeds the reader hardly opens, each with something to do about it, then all the numbers. */
export function Tidy({
  library,
  timeZone,
  openFeed,
  say,
}: {
  library: Library;
  timeZone: string;
  openFeed: (id: string) => void;
  say: (text: string, undo?: boolean) => void;
}) {
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const reading = useQuery({
    queryKey: ['tidy'],
    queryFn: () => api<Wire<ReadingByFeed>>('GET', '/api/tidy'),
  });
  if (reading.isError) {
    return (
      <div className="message" role="alert">
        <h2>We can’t show this right now</h2>
        <p>{reading.error.message}</p>
        <button className="primary" onClick={() => void reading.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  if (reading.isPending || !library.subscriptions) {
    return (
      <p className="muted tidy" role="status">
        Looking at your feeds…
      </p>
    );
  }
  const byId = new Map(library.subscriptions.map((s) => [s.id, s]));
  const lines = reading.data.feeds.flatMap((r): Line[] => {
    const feed = byId.get(r.subscriptionId);
    return feed ? [{ feed, reading: r }] : [];
  });
  const suggested = lines.filter((l) => l.reading.reason !== null);
  const share = ({ reading: r }: Line) => (r.received === 0 ? 1 : r.opened / r.received);

  const act = async (done: string, run: () => Promise<unknown>) => {
    try {
      noteOwnChange();
      await run();
      await refreshAll(client);
      // The row is gone, and the keyboard's place with it.
      heading.current?.focus();
      say(done, true);
    } catch (error) {
      say(error instanceof Error ? error.message : 'That didn’t work.');
    }
  };

  return (
    <div className="tidy">
      <section>
        <h2 tabIndex={-1} ref={heading}>
          {suggested.length === 0
            ? 'Nothing to tidy'
            : suggested.length === 1
              ? 'One feed you may not need'
              : `${String(suggested.length)} feeds you may not need`}
        </h2>
        {suggested.length === 0 ? (
          <p className="muted">
            {reading.data.countedAt === null
              ? 'We count what you read once a night, so the first numbers are here tomorrow.'
              : 'You read something from every feed that has had the time. We only suggest one after a month.'}
          </p>
        ) : (
          <ul className="places">
            {suggested.map(({ feed, reading: r }) => (
              <li key={feed.id} className="place tidy-row">
                <span>
                  <strong>
                    <FeedIcon title={feed.title} icon={feed.icon} /> {feed.title}
                  </strong>
                  <span className="muted">{why(r)}</span>
                </span>
                <div className="tidy-actions">
                  <button
                    className="secondary"
                    aria-label={`Stop following ${feed.title}`}
                    onClick={() =>
                      void act(`Stopped following ${feed.title}`, () =>
                        api('DELETE', `/api/subscriptions/${feed.id}`),
                      )
                    }
                  >
                    Stop following
                  </button>
                  <Move
                    feed={feed}
                    folders={library.folders}
                    onMove={(folder) =>
                      void act(
                        folder ? `Moved ${feed.title} to ${folder.name}` : `Moved ${feed.title}`,
                        () =>
                          api('POST', '/api/tidy/keep', {
                            id: feed.id,
                            folderId: folder?.id ?? null,
                          }),
                      )
                    }
                  />
                  <button
                    className="quiet"
                    aria-label={`Keep it: ${feed.title}`}
                    onClick={() =>
                      void act(`Keeping ${feed.title}`, () =>
                        api('POST', '/api/tidy/keep', { id: feed.id }),
                      )
                    }
                  >
                    Keep it
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {reading.data.countedAt !== null && lines.length > 0 && (
        <section>
          <h2>What you read</h2>
          <p className="muted">
            The last 3 months, least read first. Counted once a night, last time{' '}
            {when(reading.data.countedAt, new Date(), timeZone)}.
          </p>
          <table className="tidy-table">
            <thead>
              <tr>
                <th scope="col">Feed</th>
                <th scope="col">Arrived</th>
                <th scope="col">Opened</th>
                <th scope="col">Last opened</th>
              </tr>
            </thead>
            <tbody>
              {[...lines]
                .sort((a, b) => share(a) - share(b) || b.reading.received - a.reading.received)
                .map(({ feed, reading: r }) => (
                  <tr key={feed.id}>
                    <th scope="row">
                      <button
                        className="link"
                        onClick={() => {
                          openFeed(feed.id);
                        }}
                      >
                        {feed.title}
                      </button>
                    </th>
                    <td className="num">{r.received.toLocaleString('en')}</td>
                    <td className="num">{r.opened.toLocaleString('en')}</td>
                    <td className="num">
                      {r.lastOpenedAt ? when(r.lastOpenedAt, new Date(), timeZone) : 'Not yet'}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

/** Moving a feed keeps it too: it was looked at and given a place. */
function Move({
  feed,
  folders,
  onMove,
}: {
  feed: Subscription;
  folders: Folder[];
  onMove: (folder: Folder | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const others = folders.filter((f) => f.id !== feed.folderId);
  if (others.length === 0 && feed.folderId === null) return null;
  return (
    <Menu label="Move" about={feed.title} icon={FolderInput} open={open} setOpen={setOpen}>
      {others.map((f) => (
        <MenuItem
          key={f.id}
          label={f.name}
          onSelect={() => {
            setOpen(false);
            onMove(f);
          }}
        />
      ))}
      {feed.folderId !== null && (
        <MenuItem
          label="Out of its folder"
          onSelect={() => {
            setOpen(false);
            onMove(null);
          }}
        />
      )}
    </Menu>
  );
}
