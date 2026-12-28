'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { ApiError, api, type Me } from '../../../lib/api';
import { applyLook } from '../../../lib/appearance';

/** Where the link in the email leads: it signs in by itself, then opens the articles. */
export function Arrive({ token }: { token: string }) {
  const client = useQueryClient();
  const started = useRef(false);
  const { mutate, isError, error } = useMutation({
    mutationFn: () => api<Me>('POST', '/api/auth/link/redeem', { token }),
    onSuccess: (me) => {
      // Nothing from whoever used this browser before may stay.
      client.clear();
      applyLook(me.preferences);
      location.replace('/');
    },
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Take the secret out of the address bar and the browser's history.
    history.replaceState(null, '', '/sign-in');
    mutate();
  }, [mutate]);

  if (!isError) {
    return (
      <>
        <h1>Signing you in…</h1>
        <p role="status">This takes a moment.</p>
      </>
    );
  }
  const spent = error instanceof ApiError && error.code === 'invalid';
  return (
    <>
      <h1>{spent ? 'This link no longer works' : 'That didn’t work'}</h1>
      <p role="alert">
        {spent
          ? 'A link works once, for 15 minutes, and only the newest one counts.'
          : error.message}
      </p>
      {!spent && (
        <p>
          <button
            type="button"
            className="link"
            onClick={() => {
              mutate();
            }}
          >
            Try again
          </button>
        </p>
      )}
      <p>
        <Link href="/login">Send a new link</Link>
      </p>
    </>
  );
}
