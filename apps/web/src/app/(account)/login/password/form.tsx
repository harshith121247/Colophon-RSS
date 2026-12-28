'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Field,
  PasswordField,
  Problem,
  SubmitButton,
  focusFirstProblem,
  valueOf,
} from '../../../../components/form';
import { ApiError, api, type Me } from '../../../../lib/api';
import { applyLook } from '../../../../lib/appearance';
import { emailProblem } from '../../../../lib/check-account';
import { ResendLink } from '../../check-inbox';

export function LoginForm({ note }: { note?: string | undefined }) {
  const client = useQueryClient();
  const [problems, setProblems] = useState<{ email?: string; password?: string }>({});
  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      api<Me>('POST', '/api/auth/login', body),
    onSuccess: (me) => {
      // Nothing from whoever used this browser before may stay.
      client.clear();
      applyLook(me.preferences);
      location.replace('/');
    },
  });
  const unconfirmed = login.error instanceof ApiError && login.error.code === 'forbidden';

  return (
    <>
      <h1>Sign in</h1>
      {note && !login.isError && (
        <p className="note" role="status">
          {note}
        </p>
      )}
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (login.isPending || login.isSuccess) return;
          const form = e.currentTarget;
          const email = valueOf(form, 'email').trim();
          const password = valueOf(form, 'password');
          const wrongEmail = emailProblem(email);
          setProblems({
            ...(wrongEmail ? { email: wrongEmail } : {}),
            ...(password === '' ? { password: 'Enter your password.' } : {}),
          });
          if (wrongEmail ?? password === '') {
            focusFirstProblem(form);
            return;
          }
          login.mutate({ email, password });
        }}
      >
        {login.isError && (
          <Problem>
            {unconfirmed ? (
              <>
                <p>
                  Your email address isn’t confirmed yet. Open the link we sent you, then sign in.
                </p>
                <ResendLink email={login.variables.email} />
              </>
            ) : (
              login.error.message
            )}
          </Problem>
        )}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          required
          error={problems.email}
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="current-password"
          required
          error={problems.password}
        />
        <SubmitButton busy={login.isPending || login.isSuccess}>Sign in</SubmitButton>
      </form>
      <p>
        <Link href="/forgot-password">Forgot your password?</Link>
      </p>
      <p>
        New here? <Link href="/signup">Create an account</Link>
      </p>
      <p>
        <Link href="/login">Sign in without a password</Link>
      </p>
    </>
  );
}
