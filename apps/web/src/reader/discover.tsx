'use client';

import type {
  CatalogResponse,
  FollowCatalogRequest,
  WritingAboutResponse,
} from '@colophon/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Search } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Problem } from '../components/form';
import { api, ApiError } from '../lib/api';
import { aroundTheWeb, type Place } from './around-the-web';
import { refreshAll, type Folder, type Subscription } from './data';
import { plural } from './format';
import { findTopics, searchWords } from './match';
import { AddFeed, MoveFeeds } from './organize';
import { FeedIcon, Icon, Photo, type Picture } from './parts';
import { useSettled } from './search';

type Topic = CatalogResponse['topics'][number];
type Site = Topic['sites'][number];

/** Something like `example.com` or a full link, rather than words to look for. */
const isAddress = (text: string) =>
  /^(?:https?:\/\/)?[^\s/]+\.[a-z]{2,}(?:[/?#:]\S*)?$/i.test(text);

/** Free photos for a topic that has none of its own yet. */
const PICTURES: Record<string, Picture> = {
  technology: 'rocket',
  science: 'hubble',
  design: 'brick',
  food: 'coffee',
};

interface Props {
  /** The open topic, or '' for the page with all of them. */
  topic: string;
  /** Nothing followed yet: this is the first thing they see. */
  first: boolean;
  folders: Folder[];
  /** Where new feeds go unless changed (adding from inside a folder). */
  folderId: string | null;
  openTopic: (topic: string) => void;
  /** Something is about to be followed while more may be: don't leave for the articles. */
  stay: () => void;
  onFollowed: (words: string) => void;
  onAdded: (subscription: Subscription) => void;
}

/**
 * Pick websites by topic, search them, or paste any address. What is ticked stays ticked while
 * looking around, and everything is followed at once.
 */
export function Discover(props: Props) {
  const { topic: open, first, folders, openTopic } = props;
  const catalog = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<CatalogResponse>('GET', '/api/catalog'),
  });
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open === '') box.current?.focus({ preventScroll: true });
    else top.current?.focus();
  }, [open]);

  const topics = catalog.data?.topics ?? [];
  const query = text.trim();
  const topic = topics.find((t) => t.id === open);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids)
      if (on) next.add(id);
      else next.delete(id);
    setPicked(next);
  };
  const list = (sites: Site[]) => <Sites sites={sites} picked={picked} toggle={toggle} />;

  const search = (
    <div className="find">
      <Icon of={Search} />
      <input
        ref={box}
        type="search"
        aria-label="Search by topic, website or link"
        placeholder="Search by topic, website or link"
        value={text}
        maxLength={2000}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        onChange={(e) => {
          setText(e.target.value);
          if (open !== '') openTopic('');
        }}
      />
    </div>
  );

  let body;
  if (query !== '') {
    const found = findTopics(topics, query);
    body = isAddress(query) ? (
      <section className="by-link">
        <h2>Follow this website</h2>
        <AddFeed
          key={query}
          url={query}
          folders={folders}
          folderId={props.folderId}
          onAdded={props.onAdded}
        />
      </section>
    ) : (
      <>
        {found.map((t) => (
          <section key={t.id}>
            <h2>{t.name}</h2>
            {list(t.sites)}
          </section>
        ))}
        <WritingAbout
          text={query}
          besides={found.flatMap((t) => t.sites)}
          sites={topics.flatMap((t) => t.sites)}
          list={list}
        />
        {query.length > 1 && (
          <AroundTheWeb
            key={query}
            text={query}
            alone={found.length === 0}
            folderId={props.folderId}
            stay={props.stay}
          />
        )}
      </>
    );
  } else if (catalog.isError) {
    body = (
      <section role="alert">
        <h2>We can’t show the topics right now</h2>
        <p className="muted">
          {catalog.error.message} You can still paste a website’s address above.
        </p>
        <button className="secondary" onClick={() => void catalog.refetch()}>
          Try again
        </button>
      </section>
    );
  } else if (catalog.isPending) {
    body = <p role="status">Loading topics…</p>;
  } else if (topic) {
    const free = topic.sites.filter((s) => !s.following).map((s) => s.id);
    const all = free.length > 0 && free.every((id) => picked.has(id));
    body = (
      <section>
        <button
          className="quiet back-link"
          onClick={() => {
            openTopic('');
          }}
        >
          <Icon of={ArrowLeft} /> All topics
        </button>
        <header className="topic-head">
          <h2 tabIndex={-1} ref={top}>
            {topic.name}
          </h2>
          {free.length > 0 && (
            <button
              className="quiet"
              onClick={() => {
                toggle(free, !all);
              }}
            >
              {all ? 'Choose none' : 'Choose all'}
            </button>
          )}
        </header>
        {list(topic.sites)}
      </section>
    );
  } else {
    body = (
      <>
        <ul className="photo-cards" aria-label="Popular topics">
          {topics
            .filter((t) => t.featured)
            .map((t) => (
              <li key={t.id}>
                <button
                  className="photo-card"
                  data-topic={t.id}
                  onClick={() => {
                    openTopic(t.id);
                  }}
                >
                  <Photo from={t.images} fallback={PICTURES[t.id] ?? 'rocket'} />
                  <strong>{t.name}</strong>
                  <Chosen topic={t} picked={picked} />
                </button>
              </li>
            ))}
        </ul>
        {catalog.data.groups.map((group) => (
          <section key={group.name}>
            <h2>{group.name}</h2>
            <ul className="topics">
              {group.topics
                .flatMap((id) => topics.find((t) => t.id === id) ?? [])
                .map((t) => (
                  <li key={t.id}>
                    <TopicCard topic={t} picked={picked} openTopic={openTopic} />
                  </li>
                ))}
            </ul>
          </section>
        ))}
        {first && <MoveFeeds first />}
      </>
    );
  }

  return (
    <div className="discover">
      {search}
      {body}
      {picked.size > 0 && (
        <FollowBar
          key={props.folderId}
          sites={[...picked]}
          folders={folders}
          folderId={props.folderId}
          onFollowed={(words) => {
            setPicked(new Set());
            props.onFollowed(words);
          }}
        />
      )}
    </div>
  );
}

/** Websites whose latest articles mention it: finds names and things no list of topics has. */
function WritingAbout({
  text,
  sites,
  besides,
  list,
}: {
  text: string;
  sites: Site[];
  /** Already on the page. */
  besides: Site[];
  list: (sites: Site[]) => ReactNode;
}) {
  const words = useSettled(searchWords(text).join(' ')).slice(0, 100);
  const found = useQuery({
    queryKey: ['writing-about', words],
    queryFn: () =>
      api<WritingAboutResponse>('GET', `/api/catalog/writing-about?q=${encodeURIComponent(words)}`),
    enabled: words.length >= 3,
    staleTime: 60_000,
  });
  const shown = new Set(besides.map((s) => s.id));
  const more = (found.data?.sites ?? []).flatMap(({ id, article }) => {
    const site = shown.has(id) ? undefined : sites.find((s) => s.id === id);
    return site ? [{ ...site, about: article }] : [];
  });
  if (more.length === 0) return null;
  return (
    <section>
      <h2>Writing about “{words}” lately</h2>
      {list(more)}
    </section>
  );
}

/** For any word: feeds about it from places that have one for everything. */
function AroundTheWeb({
  text,
  alone,
  folderId,
  stay,
}: {
  text: string;
  /** None of our own websites matched. */
  alone: boolean;
  folderId: string | null;
  stay: () => void;
}) {
  const places = aroundTheWeb(text);
  if (places.length === 0) return null;
  return (
    <section>
      <h2>{alone ? `Follow “${text}” around the web` : 'Around the web'}</h2>
      <ul className="places">
        {places.map((place) => (
          <li key={place.url}>
            <FollowPlace place={place} folderId={folderId} stay={stay} />
          </li>
        ))}
      </ul>
      <p className="muted">
        Know a website about it? Type or paste its address above, like example.com.
      </p>
    </section>
  );
}

function FollowPlace({
  place,
  folderId,
  stay,
}: {
  place: Place;
  folderId: string | null;
  stay: () => void;
}) {
  const client = useQueryClient();
  const follow = useMutation({
    mutationFn: async () => {
      const body = { url: place.url, title: place.title, folderId };
      const result = await api<{ kind: string }>('POST', '/api/subscriptions', body);
      // A page instead of a feed: the place has nothing under this word.
      if (result.kind !== 'subscribed')
        throw new ApiError(404, 'not_found', 'There is nothing about this there.');
    },
    onMutate: stay,
    onSuccess: () => refreshAll(client),
  });
  // Following it already is as good as following it now.
  const done =
    follow.isSuccess || (follow.error instanceof ApiError && follow.error.code === 'conflict');
  return (
    <div className="place">
      <span>
        <strong>{place.name}</strong>
        <span className="muted" role={follow.isError && !done ? 'alert' : undefined}>
          {follow.isError && !done ? follow.error.message : place.about}
        </span>
      </span>
      <button
        className="secondary"
        aria-label={`${done ? 'Following' : 'Follow'} ${place.name}`}
        aria-disabled={follow.isPending || done}
        onClick={() => {
          if (!follow.isPending && !done) follow.mutate();
        }}
      >
        {done ? 'Following' : follow.isPending ? 'Following…' : 'Follow'}
      </button>
    </div>
  );
}

function Chosen({ topic, picked }: { topic: Topic; picked: ReadonlySet<string> }) {
  const n = topic.sites.filter((s) => picked.has(s.id)).length;
  return n === 0 ? null : (
    <span className="chosen">
      <Check size={13} strokeWidth={2.4} aria-hidden="true" /> {n} chosen
    </span>
  );
}

function TopicCard({
  topic,
  picked,
  openTopic,
}: {
  topic: Topic;
  picked: ReadonlySet<string>;
  openTopic: (id: string) => void;
}) {
  // One with a real icon looks better as the topic's face.
  const face = topic.sites.find((s) => s.icon) ?? topic.sites[0];
  return (
    <button
      className="topic"
      onClick={() => {
        openTopic(topic.id);
      }}
    >
      <strong>{topic.name}</strong>
      <Chosen topic={topic} picked={picked} />
      {face && (
        <span className="topic-face">
          <FeedIcon title={face.title} icon={face.icon} />
          <span>
            Featuring
            <br />
            {face.title}
          </span>
        </span>
      )}
    </button>
  );
}

function Sites({
  sites,
  picked,
  toggle,
}: {
  sites: Site[];
  picked: ReadonlySet<string>;
  toggle: (ids: string[], on: boolean) => void;
}) {
  return (
    <ul className="sites">
      {sites.map((site) => (
        <li key={site.id}>
          <label className="site">
            <input
              type="checkbox"
              checked={site.following || picked.has(site.id)}
              disabled={site.following}
              onChange={(e) => {
                toggle([site.id], e.target.checked);
              }}
            />
            <FeedIcon title={site.title} icon={site.icon} />
            <span>
              <strong>{site.title}</strong>
              <span className="muted">{site.following ? 'Following' : site.about}</span>
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function FollowBar({
  sites,
  folders,
  folderId,
  onFollowed,
}: {
  sites: string[];
  folders: Folder[];
  folderId: string | null;
  onFollowed: (words: string) => void;
}) {
  const client = useQueryClient();
  const [where, setWhere] = useState(folderId ?? 'topics');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string>();
  const follow = useMutation({
    mutationFn: (body: FollowCatalogRequest) =>
      api<{ added: number; skipped: number }>('POST', '/api/catalog/follow', body),
    onSuccess: async ({ added }) => {
      await refreshAll(client);
      void client.invalidateQueries({ queryKey: ['catalog'] });
      onFollowed(`Following ${plural(added, 'website')}`);
    },
  });
  return (
    <form
      className="follow-bar"
      method="post"
      noValidate
      aria-label="Follow the chosen websites"
      onSubmit={(e) => {
        e.preventDefault();
        if (follow.isPending) return;
        const newName = name.trim();
        setProblem(where === 'new' && newName === '' ? 'Give the new folder a name.' : undefined);
        if (where === 'new' && newName === '') return;
        follow.mutate({
          sites,
          folder:
            where === 'topics' || where === 'none'
              ? { kind: where }
              : where === 'new'
                ? { kind: 'new', name: newName }
                : { kind: 'existing', id: where },
        });
      }}
    >
      {(problem ?? follow.error) && <Problem>{problem ?? follow.error?.message}</Problem>}
      <label>
        <span>Put them in</span>
        <select
          value={where}
          onChange={(e) => {
            setWhere(e.target.value);
          }}
        >
          <option value="topics">A folder for each topic</option>
          <option value="none">No folder</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
          <option value="new">New folder…</option>
        </select>
      </label>
      {where === 'new' && (
        <input
          aria-label="New folder’s name"
          placeholder="Folder name"
          value={name}
          maxLength={100}
          autoComplete="off"
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      )}
      <button className="primary" aria-disabled={follow.isPending}>
        {follow.isPending ? 'Following…' : `Follow ${plural(sites.length, 'website')}`}
      </button>
    </form>
  );
}
