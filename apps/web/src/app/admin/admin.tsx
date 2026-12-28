'use client';

import type { AdminFeed, AdminOverview, AdminUpdateUser, AdminUser } from '@colophon/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Field, Problem, SubmitButton, valueOf } from '../../components/form';
import { api, getMe, type Wire } from '../../lib/api';
import { plural, when } from '../../reader/format';
import { useSettled } from '../../reader/search';

const size = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${String(Math.round(bytes / 1e6))} MB`;

export function AdminScreen() {
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  const zone = me.data?.timezone ?? 'UTC';
  return (
    <main className="settings">
      <p>
        <Link href="/" className="quiet back-link">
          <ArrowLeft size={17} strokeWidth={1.5} aria-hidden="true" /> Back to reading
        </Link>
      </p>
      <h1>Admin</h1>
      {me.isPending ? (
        <p role="status">Loading…</p>
      ) : me.data?.isAdmin ? (
        <>
          <Health zone={zone} />
          <People zone={zone} />
          <Feeds zone={zone} />
        </>
      ) : (
        <p>There is nothing here for you.</p>
      )}
    </main>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting-group" aria-label={title}>
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Health({ zone }: { zone: string }) {
  const overview = useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: () => api<Wire<AdminOverview>>('GET', '/api/admin/overview'),
    refetchInterval: 60_000,
  });
  if (overview.isError) return <Problem>{overview.error.message}</Problem>;
  if (overview.isPending) return <p role="status">Loading…</p>;
  const { health, accounts, feeds, articles, databaseBytes, maxAccounts, slowestTypicalMs } =
    overview.data;
  const wrong = health?.checks.filter((c) => !c.ok) ?? [];
  const facts: [string, string][] = [
    [
      'Accounts',
      `${accounts.total.toLocaleString('en')}${maxAccounts === null ? '' : ` of ${maxAccounts.toLocaleString('en')}`}, ${String(accounts.activeThisWeek)} active this week${accounts.blocked > 0 ? `, ${String(accounts.blocked)} blocked` : ''}`,
    ],
    [
      'Feeds',
      `${feeds.total.toLocaleString('en')}, ${String(feeds.degraded)} struggling, ${String(feeds.dead)} stopped`,
    ],
    ['Articles', `about ${articles.toLocaleString('en')}`],
    ['Database', size(databaseBytes)],
    [
      'Speed',
      slowestTypicalMs === null
        ? 'not measured yet'
        : `95 of 100 requests within ${String(slowestTypicalMs)} ms`,
    ],
  ];
  return (
    <Section title="The server">
      <p>
        <strong>
          {health === null
            ? 'Not checked yet'
            : wrong.length === 0
              ? 'Everything is fine'
              : `${plural(wrong.length, 'thing needs', 'things need')} a look`}
        </strong>
        {health && <span className="muted"> · checked {when(health.at, new Date(), zone)}</span>}
      </p>
      {health && (
        <ul className="checks">
          {health.checks.map((c) => (
            <li key={c.id} data-wrong={!c.ok || undefined}>
              {c.ok ? (
                <Check size={17} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <TriangleAlert size={17} strokeWidth={1.5} aria-hidden="true" />
              )}
              <span>
                {c.name}
                {!c.ok && <span className="sr">, needs a look</span>}
              </span>
              <span className="muted num">{c.detail}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className="num">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function People({ zone }: { zone: string }) {
  const [text, setText] = useState('');
  const q = useSettled(text.trim());
  const [open, setOpen] = useState<string | null>(null);
  const people = useQuery({
    queryKey: ['admin', 'users', q],
    // Results stay until the next ones are in, so an open form isn't torn away.
    placeholderData: keepPreviousData,
    queryFn: () =>
      api<{ users: Wire<AdminUser>[] }>('GET', `/api/admin/users?q=${encodeURIComponent(q)}`),
  });
  return (
    <Section title="Accounts">
      <Field
        label="Find by email"
        type="search"
        value={text}
        placeholder="Newest first"
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      {people.isError && <Problem>{people.error.message}</Problem>}
      {people.data?.users.length === 0 && <p className="muted">Nobody by that address.</p>}
      <ul className="places">
        {people.data?.users.map((user) => (
          <li key={user.id}>
            <div className="place">
              <span>
                <strong>{user.email}</strong>
                <span className="muted">
                  {[
                    user.blockedAt ? `Blocked ${when(user.blockedAt, new Date(), zone)}` : null,
                    user.isAdmin ? 'Admin' : null,
                    user.confirmed ? null : 'Not confirmed',
                    plural(user.feeds, 'feed'),
                    user.lastSeenAt
                      ? `last here ${when(user.lastSeenAt, new Date(), zone)}`
                      : `joined ${when(user.createdAt, new Date(), zone)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <button
                className="secondary"
                aria-expanded={open === user.id}
                aria-label={`Change ${user.email}`}
                onClick={() => {
                  setOpen(open === user.id ? null : user.id);
                }}
              >
                Change
              </button>
            </div>
            {open === user.id && <ChangeUser user={user} />}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function ChangeUser({ user }: { user: Wire<AdminUser> }) {
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (body: AdminUpdateUser) => api('PATCH', `/api/admin/users/${user.id}`, body),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin'] }),
  });
  const number = (form: HTMLFormElement, name: string) => {
    const text = valueOf(form, name).trim();
    return text === '' ? null : Number(text);
  };
  return (
    <form
      method="post"
      className="change-user"
      onSubmit={(e) => {
        e.preventDefault();
        if (change.isPending) return;
        change.mutate({
          maxSubscriptions: number(e.currentTarget, 'maxSubscriptions'),
          aiTokensPerMonth: number(e.currentTarget, 'aiTokensPerMonth'),
        });
      }}
    >
      {change.isError && <Problem>{change.error.message}</Problem>}
      <Field
        label="Most feeds (empty for the usual limit)"
        name="maxSubscriptions"
        type="number"
        min={0}
        defaultValue={user.maxSubscriptions ?? ''}
      />
      <Field
        label="AI allowance a month (used later)"
        name="aiTokensPerMonth"
        type="number"
        min={0}
        defaultValue={user.aiTokensPerMonth ?? ''}
      />
      <p className="setting-actions">
        <SubmitButton busy={change.isPending}>Save limits</SubmitButton>
        {!user.isAdmin && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (!change.isPending) change.mutate({ blocked: user.blockedAt === null });
            }}
          >
            {user.blockedAt === null ? 'Block this account' : 'Unblock'}
          </button>
        )}
      </p>
      {change.isSuccess && <p role="status">Saved.</p>}
    </form>
  );
}

function Feeds({ zone }: { zone: string }) {
  const client = useQueryClient();
  const [text, setText] = useState('');
  const q = useSettled(text.trim());
  const feeds = useQuery({
    queryKey: ['admin', 'feeds', q],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api<{ feeds: Wire<AdminFeed>[] }>('GET', `/api/admin/feeds?q=${encodeURIComponent(q)}`),
  });
  const change = useMutation({
    mutationFn: ({ id, action }: { id: number; action: 'retry' | 'stop' }) =>
      api('POST', `/api/admin/feeds/${String(id)}`, { action }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin'] }),
  });
  return (
    <Section title="Feeds">
      <Field
        label="Find by name or address"
        type="search"
        value={text}
        placeholder="Only those in trouble"
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      {(feeds.isError || change.isError) && (
        <Problem>{(feeds.error ?? change.error)?.message}</Problem>
      )}
      {feeds.data?.feeds.length === 0 && (
        <p className="muted">{q === '' ? 'No feed is in trouble.' : 'No such feed.'}</p>
      )}
      <ul className="places">
        {feeds.data?.feeds.map((feed) => {
          const name = feed.title ?? feed.url;
          const [action, label] =
            feed.health === 'active'
              ? (['stop', 'Stop'] as const)
              : (['retry', 'Try again'] as const);
          return (
            <li key={feed.id} className="place">
              <span>
                <strong>{name}</strong>
                <span className="muted">
                  {[
                    { active: 'Working', degraded: 'Struggling', dead: 'Stopped' }[feed.health],
                    feed.lastErrorClass,
                    plural(feed.followers, 'follower'),
                    feed.lastSuccessAt
                      ? `worked ${when(feed.lastSuccessAt, new Date(), zone)}`
                      : 'never worked',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="muted">{feed.url}</span>
              </span>
              <button
                className="secondary"
                aria-label={`${label}: ${name}`}
                onClick={() => {
                  if (!change.isPending) change.mutate({ id: feed.id, action });
                }}
              >
                {label}
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
