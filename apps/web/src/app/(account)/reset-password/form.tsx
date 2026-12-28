'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  PasswordField,
  Problem,
  SubmitButton,
  focusFirstProblem,
  valueOf,
} from '../../../components/form';
import { api } from '../../../lib/api';
import { newPasswordProblem, passwordHint } from '../../../lib/check-account';

export function ResetForm({ token }: { token: string }) {
  const [problem, setProblem] = useState<string>();
  const reset = useMutation({
    mutationFn: (password: string) => api('POST', '/api/auth/password/reset', { token, password }),
    onSuccess: () => {
      location.replace('/login/password?reset=1');
    },
  });
  useEffect(() => {
    // Take the secret out of the address bar and the browser's history.
    history.replaceState(null, '', '/reset-password');
  }, []);

  if (token === '') {
    return (
      <>
        <h1>This link isn’t complete</h1>
        <p>Open the link in our email again, or ask for a new one.</p>
        <p>
          <Link href="/forgot-password">Send a new link</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Choose a new password</h1>
      <p>You’ll be signed out everywhere, then you can sign in with the new password.</p>
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (reset.isPending || reset.isSuccess) return;
          const password = valueOf(e.currentTarget, 'password');
          const wrong = newPasswordProblem(password);
          setProblem(wrong);
          if (wrong) focusFirstProblem(e.currentTarget);
          else reset.mutate(password);
        }}
      >
        {reset.isError && (
          <Problem>
            <p>{reset.error.message}</p>
            <p>
              <Link href="/forgot-password">Send a new link</Link>
            </p>
          </Problem>
        )}
        <PasswordField
          label="New password"
          name="password"
          autoComplete="new-password"
          required
          hint={passwordHint}
          error={problem}
        />
        <SubmitButton busy={reset.isPending || reset.isSuccess}>Change password</SubmitButton>
      </form>
    </>
  );
}
