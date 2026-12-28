'use client';

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type RefObject } from 'react';
import type { EntryPage, QueryCheck } from '@colophon/contracts';
import { Field, Problem, SubmitButton, valueOf } from '../components/form';
import { api, type Wire } from '../lib/api';
import { listPath, refreshAll, type SmartFolder } from './data';
import { Dialog, Photo, type Picture } from './parts';

/** The text once typing has paused, so each letter doesn't ask the server. */
export function useSettled(text: string, ms = 250): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(text);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [text, ms]);
  return settled;
}

/** Whether a search reads, asked of the same parser that will run it. */
export function useCheck(text: string) {
  return useQuery({
    queryKey: ['check', text],
    enabled: text.trim() !== '',
    queryFn: () =>
      api<QueryCheck>('GET', `/api/query/check?${new URLSearchParams({ q: text }).toString()}`),
    staleTime: Infinity,
  });
}

export function CheckProblem({ text, check }: { text: string; check: QueryCheck | undefined }) {
  if (!check || check.ok) return null;
  const { message, start, end } = check.error;
  return (
    <p className="search-problem">
      <code>
        {text.slice(0, start)}
        <mark>{text.slice(start, Math.max(end, start + 1)) || ' '}</mark>
        {text.slice(Math.max(end, start + 1))}
      </code>
      <span>{message}</span>
    </p>
  );
}

export function SearchBox({
  box,
  value,
  onType,
  onEnter,
  onLeave,
  status,
}: {
  box: RefObject<HTMLInputElement | null>;
  value: string;
  onType: (text: string) => void;
  onEnter: () => void;
  onLeave: () => void;
  status: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="search" role="search">
      <input
        ref={box}
        type="search"
        aria-label="Search your articles"
        aria-describedby={id}
        value={value}
        maxLength={1000}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        placeholder="Search your articles"
        onChange={(e) => {
          onType(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault();
            onEnter();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onLeave();
          }
        }}
      />
      <div id={id} className="search-says" aria-live="polite">
        {status}
      </div>
    </div>
  );
}

const CARDS: { text: string; name: string; picture: Picture }[] = [
  { text: 'after:1d', name: 'Today', picture: 'coffee' },
  { text: 'is:unread after:7d', name: 'Unread this week', picture: 'rocket' },
  { text: 'is:starred OR is:saved', name: 'Starred and saved', picture: 'hubble' },
  { text: 'has:image', name: 'With photos', picture: 'brick' },
];

const TIPS: [string, string][] = [
  ['Two words together', '"climate change"'],
  ['A word in the title', 'title:review'],
  ['Leaving a word out', 'phone -apple'],
  ['One website only', 'feed:"BBC News"'],
];

/** Before typing: ready-made searches, each with a photo from what it finds. */
export function SearchHome({ use }: { use: (text: string) => void }) {
  const found = useQueries({
    queries: CARDS.map(({ text }) => ({
      queryKey: ['entries', 'search-card', text],
      queryFn: () => api<Wire<EntryPage>>('GET', listPath({ view: 'all', state: 'all', q: text })),
      staleTime: 5 * 60_000,
    })),
  });
  // A different photo on each card, though the same article is often in several.
  const taken = new Set<string>();
  const photos = found.map(({ data }) => {
    const mine = (data?.items ?? [])
      .map((i) => i.image)
      .filter((src) => src !== null && !taken.has(src))
      .slice(0, 4) as string[];
    for (const src of mine) taken.add(src);
    return mine;
  });
  return (
    <div className="discover">
      <ul className="photo-cards" aria-label="Ready-made searches">
        {CARDS.map((card, i) => (
          <li key={card.text}>
            <button
              className="photo-card"
              onClick={() => {
                use(card.text);
              }}
            >
              <Photo from={photos[i] ?? []} fallback={card.picture} />
              <strong>{card.name}</strong>
            </button>
          </li>
        ))}
      </ul>
      <section>
        <h2>More ways to search</h2>
        <ul className="search-tips">
          {TIPS.map(([what, text]) => (
            <li key={text}>
              <button
                onClick={() => {
                  use(text);
                }}
              >
                <span>{what}</span>
                <code>{text}</code>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Makes or changes a smart folder, checking its search while you type. */
export function SmartFolderDialog({
  folder,
  query: startWith,
  onSaved,
  onClose,
}: {
  folder: SmartFolder | null;
  query: string;
  onSaved: (folder: SmartFolder) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [text, setText] = useState(startWith);
  const [problem, setProblem] = useState<string>();
  const settled = useSettled(text);
  const check = useCheck(settled);
  const save = useMutation({
    mutationFn: (body: { name: string; query: string }) =>
      folder
        ? api<SmartFolder>('PATCH', `/api/smart-folders/${folder.id}`, body)
        : api<SmartFolder>('POST', '/api/smart-folders', body),
    onSuccess: async (saved) => {
      await refreshAll(client);
      onSaved(saved);
      onClose();
    },
  });
  return (
    <Dialog title={folder ? 'Edit smart folder' : 'Save as a smart folder'} onClose={onClose}>
      <p className="muted dialog-lead">
        A smart folder is a saved search. It fills itself with whatever matches.
      </p>
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (save.isPending) return;
          const name = valueOf(e.currentTarget, 'name').trim();
          setProblem(name === '' ? 'Enter a name.' : undefined);
          if (name !== '' && check.data?.ok !== false) save.mutate({ name, query: text });
        }}
      >
        {save.isError && <Problem>{save.error.message}</Problem>}
        <Field
          label="Name"
          name="name"
          defaultValue={folder?.name ?? ''}
          maxLength={100}
          autoComplete="off"
          autoFocus
          error={problem}
        />
        <Field
          label="Search"
          name="query"
          value={text}
          maxLength={1000}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
        <div aria-live="polite">
          <CheckProblem text={settled} check={check.data} />
        </div>
        <SubmitButton busy={save.isPending}>Save</SubmitButton>
      </form>
    </Dialog>
  );
}
