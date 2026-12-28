'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Field, Problem, SubmitButton, focusFirstProblem, valueOf } from '../../../components/form';
import { api } from '../../../lib/api';
import { emailProblem } from '../../../lib/check-account';

const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The way in for everybody: a new address gets an account, a known one is signed in. */
export function SignInForm({ note, google }: { note?: string | undefined; google: boolean }) {
  const [problem, setProblem] = useState<string>();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const send = useMutation({
    mutationFn: (email: string) => api('POST', '/api/auth/link', { email, timezone: here() }),
    onSuccess: (_data, email) => {
      setSentTo(email);
    },
  });
  useEffect(() => {
    if (sentTo) heading.current?.focus();
  }, [sentTo]);

  if (sentTo) {
    return (
      <>
        <h1 tabIndex={-1} ref={heading}>
          Check your inbox
        </h1>
        <p>
          We sent a link to <strong>{sentTo}</strong>. Open it on this device to start reading. It
          works once, for 15 minutes.
        </p>
        <p>Nothing there after a few minutes? Look in the spam folder.</p>
        <p>
          <button
            type="button"
            className="link"
            onClick={() => {
              setSentTo(null);
              send.reset();
            }}
          >
            Send another link, or use a different address
          </button>
        </p>
      </>
    );
  }

  return (
    <>
      <h1>Sign in or create an account</h1>
      {note && !send.isError && (
        <p className="note" role="status">
          {note}
        </p>
      )}
      {google && (
        <>
          <p className="provider">
            {/* An ordinary link: it leaves for Google by way of our API. */}
            <a
              className="secondary"
              href="/api/auth/google"
              onClick={(e) => {
                e.currentTarget.href = `/api/auth/google?timezone=${encodeURIComponent(here())}`;
              }}
            >
              Continue with Google
            </a>
          </p>
          <p className="or">or</p>
        </>
      )}
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (send.isPending) return;
          const email = valueOf(e.currentTarget, 'email').trim();
          const wrong = emailProblem(email);
          setProblem(wrong);
          if (wrong) focusFirstProblem(e.currentTarget);
          else send.mutate(email);
        }}
      >
        {send.isError && <Problem>{send.error.message}</Problem>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          hint="We’ll send a link that signs you in. No password needed."
          error={problem}
        />
        <SubmitButton busy={send.isPending}>Email me a link</SubmitButton>
      </form>
      <p>
        <Link href="/login/password">Use a password instead</Link>
      </p>
      <p className="muted">
        By creating an account you agree to the <Link href="/terms">terms</Link> and the{' '}
        <Link href="/privacy">privacy policy</Link>.
      </p>
    </>
  );
}
