'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  Field,
  PasswordField,
  Problem,
  SubmitButton,
  focusFirstProblem,
  valueOf,
} from '../../../components/form';
import { api } from '../../../lib/api';
import { emailProblem, newPasswordProblem, passwordHint } from '../../../lib/check-account';
import { ResendLink } from '../check-inbox';

export function SignupForm() {
  const [problems, setProblems] = useState<{ email?: string; password?: string }>({});
  const [sentTo, setSentTo] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const signup = useMutation({
    mutationFn: (body: { email: string; password: string; timezone: string }) =>
      api('POST', '/api/auth/signup', body),
    onSuccess: (_data, body) => {
      setSentTo(body.email);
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
          We sent a link to <strong>{sentTo}</strong>. Open it to confirm your address and start
          reading. It works for 24 hours.
        </p>
        <p>Nothing there after a few minutes? Look in the spam folder.</p>
        <ResendLink email={sentTo} />
        <p>
          <button
            type="button"
            className="link"
            onClick={() => {
              setSentTo(null);
              signup.reset();
            }}
          >
            Use a different address
          </button>
        </p>
      </>
    );
  }

  return (
    <>
      <h1>Create your account</h1>
      <p>Follow the websites you like, and finish reading them.</p>
      {/* method="post": if scripts haven't loaded yet, a password must never land in the address. */}
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (signup.isPending) return;
          const form = e.currentTarget;
          const email = valueOf(form, 'email').trim();
          const password = valueOf(form, 'password');
          const found = { email: emailProblem(email), password: newPasswordProblem(password) };
          setProblems({
            ...(found.email ? { email: found.email } : {}),
            ...(found.password ? { password: found.password } : {}),
          });
          if (found.email ?? found.password) {
            focusFirstProblem(form);
            return;
          }
          signup.mutate({
            email,
            password,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
        }}
      >
        {signup.isError && <Problem>{signup.error.message}</Problem>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          error={problems.email}
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="new-password"
          required
          hint={passwordHint}
          error={problems.password}
        />
        <p className="muted">
          By creating an account you agree to the <Link href="/terms">terms</Link> and the{' '}
          <Link href="/privacy">privacy policy</Link>.
        </p>
        <SubmitButton busy={signup.isPending}>Create account</SubmitButton>
      </form>
      <p>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </>
  );
}
