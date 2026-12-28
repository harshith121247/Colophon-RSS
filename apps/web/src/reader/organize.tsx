'use client';

import type { ImportStatus, SubscribeResponse, TagDto } from '@colophon/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Field, Problem, SubmitButton, valueOf } from '../components/form';
import { api, type Wire } from '../lib/api';
import {
  noteOwnChange,
  refreshAll,
  type Detail,
  type Folder,
  type Library,
  type SmartFolder,
  type Subscription,
} from './data';
import { plural } from './format';
import { Dialog } from './parts';

function FolderPicker({ folders, value }: { folders: Folder[]; value: string | null }) {
  if (folders.length === 0) return null;
  return (
    <div className="field">
      <label htmlFor="feed-folder">Folder</label>
      <select id="feed-folder" name="folder" defaultValue={value ?? ''}>
        <option value="">Not in a folder</option>
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Finds the feed of the website at `url` and follows it. */
export function AddFeed({
  url,
  folders,
  folderId = null,
  onAdded,
}: {
  url: string;
  folders: Folder[];
  folderId?: string | null;
  onAdded: (subscription: Subscription) => void;
}) {
  const client = useQueryClient();
  const [folder, setFolder] = useState<string | null>(folderId);
  const choices = useRef<HTMLHeadingElement>(null);
  const add = useMutation({
    mutationFn: (body: { url: string; folderId: string | null }) =>
      api<Wire<SubscribeResponse>>('POST', '/api/subscriptions', body),
    onSuccess: async (result) => {
      if (result.kind === 'choices') return;
      await refreshAll(client);
      onAdded(result.subscription);
    },
  });
  const picking = add.data?.kind === 'choices' ? add.data.feeds : null;
  useEffect(() => {
    if (picking) choices.current?.focus();
  }, [picking]);

  if (picking) {
    return (
      <div className="tips">
        <h3 tabIndex={-1} ref={choices}>
          This website has {plural(picking.length, 'feed')}. Which one?
        </h3>
        <ul>
          {picking.map((f) => (
            <li key={f.url}>
              <button
                onClick={() => {
                  add.mutate({ url: f.url, folderId: folder });
                }}
              >
                <strong>{f.title ?? f.url}</strong>
                <span>{f.url}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <form
      method="post"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (add.isPending) return;
        const chosen = valueOf(e.currentTarget, 'folder');
        setFolder(chosen === '' ? null : chosen);
        add.mutate({ url, folderId: chosen === '' ? null : chosen });
      }}
    >
      {add.isError && <Problem>{add.error.message}</Problem>}
      <p className="by-link-url">{url}</p>
      <FolderPicker folders={folders} value={folder} />
      <SubmitButton busy={add.isPending}>Follow</SubmitButton>
    </form>
  );
}

export function EditFeed({
  feed,
  folders,
  onClose,
}: {
  feed: Subscription;
  folders: Folder[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (body: { title: string | null; folderId: string | null }) =>
      api('PATCH', `/api/subscriptions/${feed.id}`, body),
    onSuccess: async () => {
      await refreshAll(client);
      onClose();
    },
  });
  return (
    <Dialog title="Name and folder" onClose={onClose}>
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (save.isPending) return;
          const title = valueOf(e.currentTarget, 'title').trim();
          const folder = valueOf(e.currentTarget, 'folder');
          save.mutate({
            title: title === '' || title === feed.feedTitle ? null : title,
            folderId: folder === '' ? null : folder,
          });
        }}
      >
        {save.isError && <Problem>{save.error.message}</Problem>}
        <Field
          label="Name"
          name="title"
          defaultValue={feed.title}
          maxLength={200}
          autoFocus
          hint={feed.customTitle ? 'Leave it empty to use the website’s own name.' : undefined}
        />
        <FolderPicker folders={folders} value={feed.folderId} />
        <SubmitButton busy={save.isPending}>Save</SubmitButton>
      </form>
    </Dialog>
  );
}

/** Asks for one name: a new folder, or a new name for a folder, tag or smart folder. */
export function NameDialog({
  title,
  label,
  value = '',
  action,
  run,
  onClose,
}: {
  title: string;
  label: string;
  value?: string;
  action: string;
  run: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [problem, setProblem] = useState<string>();
  const save = useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await refreshAll(client);
      onClose();
    },
  });
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (save.isPending) return;
          const name = valueOf(e.currentTarget, 'name').trim();
          setProblem(name === '' ? 'Enter a name.' : undefined);
          if (name !== '') save.mutate(name);
        }}
      >
        {save.isError && <Problem>{save.error.message}</Problem>}
        <Field
          label={label}
          name="name"
          defaultValue={value}
          maxLength={100}
          autoComplete="off"
          autoFocus
          error={problem}
        />
        <SubmitButton busy={save.isPending}>{action}</SubmitButton>
      </form>
    </Dialog>
  );
}

/** Tick the tags this article should have, or make a new one. */
export function TagsDialog({
  entry,
  tags,
  onClose,
}: {
  entry: Detail;
  tags: TagDto[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState(() => new Set(entry.tags.map((t) => t.id)));
  const [added, setAdded] = useState<TagDto[]>([]);
  const all = [...tags, ...added.filter((a) => !tags.some((t) => t.id === a.id))];
  const create = useMutation({
    mutationFn: (name: string) => api<TagDto>('POST', '/api/tags', { name }),
    onSuccess: (tag) => {
      noteOwnChange();
      setAdded([...added, tag]);
      setChosen(new Set(chosen).add(tag.id));
    },
  });
  const save = useMutation({
    mutationFn: () => api('PUT', `/api/entries/${String(entry.id)}/tags`, { tagIds: [...chosen] }),
    onSuccess: async () => {
      await refreshAll(client);
      onClose();
    },
  });
  return (
    <Dialog title="Tags" onClose={onClose}>
      <form
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const name = valueOf(form, 'tag').trim();
          if (name === '' || create.isPending) return;
          create.mutate(name, {
            onSuccess: () => {
              form.reset();
            },
          });
        }}
      >
        {create.isError && <Problem>{create.error.message}</Problem>}
        <Field label="New tag" name="tag" maxLength={60} autoComplete="off" autoFocus>
          <button className="quiet">Add</button>
        </Field>
      </form>
      {all.length > 0 && (
        <fieldset className="ticks">
          <legend className="field-label">This article’s tags</legend>
          {all.map((tag) => (
            <label key={tag.id}>
              <input
                type="checkbox"
                checked={chosen.has(tag.id)}
                onChange={() => {
                  const next = new Set(chosen);
                  if (!next.delete(tag.id)) next.add(tag.id);
                  setChosen(next);
                }}
              />
              {tag.name}
            </label>
          ))}
        </fieldset>
      )}
      {save.isError && <Problem>{save.error.message}</Problem>}
      <p className="actions dialog-actions">
        <button
          className="primary"
          aria-disabled={save.isPending}
          onClick={() => {
            if (!save.isPending) save.mutate();
          }}
        >
          Save tags
        </button>
      </p>
    </Dialog>
  );
}

interface Progress {
  importId: string;
  status: ImportStatus['status'];
  total: number;
  processed: number;
}

/** Bring feeds over from another reader, watch them arrive, or take a copy away. */
/** `first`: shown to someone with no feeds yet, so there is nothing to export. */
export function MoveFeeds({ first = false }: { first?: boolean }) {
  const client = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const live = useQuery<Progress | null>({
    queryKey: ['import-progress'],
    queryFn: () => null,
    staleTime: Infinity,
  });
  const latest = useQuery({
    queryKey: ['import'],
    queryFn: async () =>
      (await api<{ import: Wire<ImportStatus> | null }>('GET', '/api/opml/imports/latest')).import,
    // Live news usually says when it is finished; this covers a lost connection.
    refetchInterval: (query) =>
      query.state.data?.status === 'pending' || query.state.data?.status === 'running'
        ? 5000
        : false,
  });
  const start = useMutation({
    mutationFn: async (chosen: File) => {
      const text = await chosen.arrayBuffer();
      return api<Wire<ImportStatus>>('POST', '/api/opml/import', new Blob([text]));
    },
    onSuccess: (job) => {
      client.setQueryData(['import'], job);
    },
    onSettled: () => {
      if (file.current) file.current.value = '';
    },
  });
  const job = latest.data;
  const progress = live.data?.importId === job?.id ? live.data : null;
  const busy = job?.status === 'pending' || job?.status === 'running';
  const done = Math.max(job?.processed ?? 0, progress?.processed ?? 0);
  return (
    <div className="move">
      <p>
        Moving from another reader? Export your feeds there (the file usually ends in .opml or .xml)
        and choose it here.
      </p>
      {start.isError && <Problem>{start.error.message}</Problem>}
      <div className="actions">
        <label className={`${first ? 'secondary' : 'primary'} file`}>
          {start.isPending ? 'Reading the file…' : 'Choose a file to import'}
          <input
            ref={file}
            type="file"
            className="sr"
            accept=".opml,.xml,text/xml,application/xml,text/x-opml"
            disabled={start.isPending || busy}
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              if (chosen) start.mutate(chosen);
            }}
          />
        </label>
        {!first && (
          <a className="secondary" href="/api/opml/export" download>
            Export my feeds
          </a>
        )}
      </div>
      {job && busy && (
        <div role="status">
          <p>
            Importing: {done} of {plural(job.total, 'feed')}
          </p>
          <progress max={job.total} value={done} aria-label="Import progress" />
        </div>
      )}
      {job && !busy && (
        <div role="status">
          <p>
            <strong>
              {job.status === 'done' ? 'Import finished' : 'The import stopped early'}
            </strong>
            : {plural(job.added, 'feed')} added
            {job.skipped > 0 && `, ${String(job.skipped)} skipped`}
            {job.failed > 0 && `, ${String(job.failed)} couldn’t be added`}.
          </p>
          {job.report.length > 0 && (
            <details>
              <summary>See which ones, and why</summary>
              <ul>
                {job.report.map((line, i) => (
                  <li key={`${line.url ?? ''}${String(i)}`}>
                    {line.title ?? line.url ?? 'A line without an address'}: {line.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** What the open view is, with the changes that make sense for it. */
export function describeView(view: string, library: Library) {
  const [kind = 'all', id = ''] = view.split(':');
  const feed: Subscription | undefined = library.subscriptions?.find((s) => s.id === id);
  const folder: Folder | undefined = library.folders.find((f) => f.id === id);
  const tag = library.tags.find((t) => t.id === id);
  const smart: SmartFolder | undefined = library.smart.find((s) => s.id === id);
  const title =
    kind === 'all'
      ? 'All articles'
      : kind === 'starred'
        ? 'Starred'
        : kind === 'saved'
          ? 'Saved'
          : kind === 'explore'
            ? 'Explore'
            : kind === 'due'
              ? 'Worth another look'
              : kind === 'tidy'
                ? 'Tidy up'
                : (feed?.title ?? folder?.name ?? tag?.name ?? smart?.name ?? null);
  return { kind, id, title, feed, folder, tag, smart };
}
