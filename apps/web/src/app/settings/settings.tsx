'use client';

import type { UpdateProfileRequest } from '@colophon/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { ReadingChoices, ReturningChoice } from './reading';
import { useState, type ReactNode } from 'react';
import {
  Field,
  PasswordField,
  Problem,
  SubmitButton,
  focusFirstProblem,
  valueOf,
} from '../../components/form';
import { api, getMe, updateMe, type Me } from '../../lib/api';
import { leave } from '../../lib/leave';
import { MoveFeeds } from '../../reader/organize';
import { newPasswordProblem, passwordHint } from '../../lib/check-account';

export function SettingsScreen() {
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  return (
    <main className="settings">
      <p>
        <Link href="/" className="quiet back-link">
          <ArrowLeft size={17} strokeWidth={1.5} aria-hidden="true" /> Back to reading
        </Link>
      </p>
      <h1>Settings</h1>
      {me.isError && (
        <div role="alert">
          <p>{me.error.message}</p>
          <p>
            <button className="link" onClick={() => void me.refetch()}>
              Try again
            </button>
          </p>
        </div>
      )}
      {me.isPending && <p role="status">Loading your settings…</p>}
      {me.data && (
        <>
          <Section title="Reading">
            <ReadingChoices me={me.data} />
          </Section>
          <Section title="Saved articles">
            <ReturningChoice me={me.data} />
          </Section>
          <Section title="Your feeds">
            <MoveFeeds />
          </Section>
          <About me={me.data} />
          {me.data.hasPassword ? <Password /> : <AddPassword email={me.data.email} />}
          <Section title="Your data">
            <p>
              Your account, feeds, folders, tags, and the articles you starred or saved, in one
              file.
            </p>
            <p className="setting-actions">
              <a className="secondary" href="/api/me/export" download>
                Download my data
              </a>
            </p>
          </Section>
          <Leaving me={me.data} />
          <p className="muted">
            <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link>
            {me.data.isAdmin && (
              <>
                {' '}
                · <Link href="/admin">Admin</Link>
              </>
            )}
          </p>
        </>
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

function timezones(current: string): string[] {
  const known = Intl.supportedValuesOf('timeZone');
  return known.includes(current) ? known : [current, ...known];
}

function About({ me }: { me: Me }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (change: UpdateProfileRequest) => updateMe(change),
    onSuccess: (next) => {
      client.setQueryData(['me'], next);
    },
  });
  return (
    <Section title="You">
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (save.isPending) return;
          const name = valueOf(e.currentTarget, 'displayName').trim();
          save.mutate({
            displayName: name === '' ? null : name,
            timezone: valueOf(e.currentTarget, 'timezone'),
          });
        }}
      >
        {save.isError && <Problem>{save.error.message}</Problem>}
        <Field label="Email" value={me.email} readOnly />
        <Field
          label="Name (optional)"
          name="displayName"
          autoComplete="name"
          maxLength={100}
          defaultValue={me.displayName ?? ''}
        />
        <div className="field">
          <label htmlFor="timezone">Time zone</label>
          <select id="timezone" name="timezone" defaultValue={me.timezone}>
            {timezones(me.timezone).map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </div>
        <SubmitButton busy={save.isPending}>Save</SubmitButton>
        {save.isSuccess && <p role="status">Saved.</p>}
      </form>
    </Section>
  );
}

function Password() {
  const [problems, setProblems] = useState<{ current?: string; next?: string }>({});
  const change = useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) =>
      api('POST', '/api/auth/password/change', body),
  });
  return (
    <Section title="Password">
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (change.isPending) return;
          const form = e.currentTarget;
          const currentPassword = valueOf(form, 'currentPassword');
          const newPassword = valueOf(form, 'newPassword');
          const next = newPasswordProblem(newPassword);
          setProblems({
            ...(currentPassword === '' ? { current: 'Enter your current password.' } : {}),
            ...(next ? { next } : {}),
          });
          if (currentPassword === '' || next) {
            focusFirstProblem(form);
            return;
          }
          change.mutate(
            { currentPassword, newPassword },
            {
              onSuccess: () => {
                form.reset();
              },
            },
          );
        }}
      >
        {change.isError && <Problem>{change.error.message}</Problem>}
        <PasswordField
          label="Current password"
          name="currentPassword"
          autoComplete="current-password"
          required
          error={problems.current}
        />
        <PasswordField
          label="New password"
          name="newPassword"
          autoComplete="new-password"
          required
          hint={passwordHint}
          error={problems.next}
        />
        <SubmitButton busy={change.isPending}>Change password</SubmitButton>
        {change.isSuccess && <p role="status">Changed. Your other devices have been signed out.</p>}
      </form>
    </Section>
  );
}

/** For readers who came in with a link or Google. */
function AddPassword({ email }: { email: string }) {
  return (
    <Section title="Password">
      <p>
        You don’t need one: you sign in with a link we email you, or with Google. You can still add
        one if you like.
      </p>
      <EmailedStep
        label="Email me a link to add a password"
        send={() => api('POST', '/api/auth/password/forgot', { email })}
        done={`We sent a link to ${email}. It works for one hour.`}
      />
    </Section>
  );
}

/** A step that goes on in the reader's inbox. */
function EmailedStep(props: {
  label: string;
  send: () => Promise<unknown>;
  done: string;
  children?: ReactNode;
}) {
  const step = useMutation({ mutationFn: props.send });
  if (step.isSuccess) return <p role="status">{props.done}</p>;
  return (
    <>
      {step.isError && <Problem>{step.error.message}</Problem>}
      <p className="setting-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (!step.isPending) step.mutate();
          }}
        >
          {step.isPending ? 'Sending…' : props.label}
        </button>
        {props.children}
      </p>
    </>
  );
}

function Leaving({ me: { email, hasPassword } }: { me: Me }) {
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState<string>();
  const signOut = useMutation({
    mutationFn: (everywhere: boolean) =>
      api('POST', everywhere ? '/api/auth/logout-all' : '/api/auth/logout'),
    onSuccess: () => {
      void leave('/login');
    },
  });
  const remove = useMutation({
    mutationFn: (password: string) => api('DELETE', '/api/me', { password }),
    onSuccess: () => {
      void leave('/login?deleted=1');
    },
  });
  return (
    <Section title="Leaving">
      <p className="setting-actions">
        <button
          className="secondary"
          onClick={() => {
            signOut.mutate(false);
          }}
        >
          Sign out
        </button>
        <button
          className="secondary"
          onClick={() => {
            signOut.mutate(true);
          }}
        >
          Sign out on every device
        </button>
      </p>
      {signOut.isError && (
        <p className="problem" role="alert">
          {signOut.error.message}
        </p>
      )}
      {deleting && !hasPassword && (
        <div className="delete">
          <h3>Delete the account for {email}?</h3>
          <p>
            Your feeds, folders, tags, stars and saved articles will be deleted. This can’t be
            undone. To be sure it’s you, we’ll email you a link that finishes it.
          </p>
          <EmailedStep
            label="Email me the link"
            send={() => api('POST', '/api/me/delete-link')}
            done={`We sent a link to ${email}. Nothing is deleted until you open it and confirm.`}
          >
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDeleting(false);
              }}
            >
              Keep my account
            </button>
          </EmailedStep>
        </div>
      )}
      {deleting && hasPassword && (
        <form
          method="post"
          noValidate
          className="delete"
          onSubmit={(e) => {
            e.preventDefault();
            if (remove.isPending || remove.isSuccess) return;
            const password = valueOf(e.currentTarget, 'password');
            setProblem(password === '' ? 'Enter your password.' : undefined);
            if (password === '') focusFirstProblem(e.currentTarget);
            else remove.mutate(password);
          }}
        >
          <h3>Delete the account for {email}?</h3>
          <p>
            Your feeds, folders, tags, stars and saved articles are deleted straight away. This
            can’t be undone.
          </p>
          {remove.isError && <Problem>{remove.error.message}</Problem>}
          <PasswordField
            label="Your password"
            name="password"
            autoComplete="current-password"
            required
            autoFocus
            error={problem}
          />
          <p className="setting-actions">
            <SubmitButton busy={remove.isPending || remove.isSuccess}>
              Delete my account
            </SubmitButton>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDeleting(false);
              }}
            >
              Keep my account
            </button>
          </p>
        </form>
      )}
      {!deleting && (
        <p>
          <button
            className="link"
            onClick={() => {
              setDeleting(true);
            }}
          >
            Delete my account
          </button>
        </p>
      )}
    </Section>
  );
}
