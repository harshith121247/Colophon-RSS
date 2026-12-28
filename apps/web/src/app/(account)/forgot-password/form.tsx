'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Field, Problem, SubmitButton, focusFirstProblem, valueOf } from '../../../components/form';
import { api } from '../../../lib/api';
import { emailProblem } from '../../../lib/check-account';

export function ForgotForm() {
  const [problem, setProblem] = useState<string>();
  const ask = useMutation({
    mutationFn: (email: string) => api('POST', '/api/auth/password/forgot', { email }),
  });
  if (ask.isSuccess) {
    return (
      <>
        <h1>Check your inbox</h1>
        {/* Worded the same whether or not the address has an account (ADR 0006). */}
        <p role="status">
          If <strong>{ask.variables}</strong> has an account, we sent it a link to choose a new
          password. It works for one hour.
        </p>
        <p>
          <Link href="/login">Back to sign in</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Reset your password</h1>
      <p>Tell us your email address and we’ll send you a link to choose a new password.</p>
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ask.isPending) return;
          const email = valueOf(e.currentTarget, 'email').trim();
          const wrong = emailProblem(email);
          setProblem(wrong);
          if (wrong) focusFirstProblem(e.currentTarget);
          else ask.mutate(email);
        }}
      >
        {ask.isError && <Problem>{ask.error.message}</Problem>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          error={problem}
        />
        <SubmitButton busy={ask.isPending}>Send the link</SubmitButton>
      </form>
      <p>
        <Link href="/login">Back to sign in</Link>
      </p>
    </>
  );
}
