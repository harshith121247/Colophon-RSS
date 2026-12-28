'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect } from 'react';
import { Problem } from '../../../components/form';
import { api } from '../../../lib/api';
import { leave } from '../../../lib/leave';

/** Where the link in the "delete my account" email leads. Nothing happens without the button. */
export function ConfirmDelete({ token }: { token: string }) {
  const remove = useMutation({
    mutationFn: () => api('POST', '/api/auth/delete-account', { token }),
    onSuccess: () => {
      void leave('/login?deleted=1');
    },
  });
  useEffect(() => {
    history.replaceState(null, '', '/delete-account');
  }, []);
  return (
    <>
      <h1>Delete your account?</h1>
      <p>
        Your feeds, folders, tags, stars and saved articles are deleted straight away. This can’t be
        undone.
      </p>
      {remove.isError && <Problem>{remove.error.message}</Problem>}
      <p className="setting-actions">
        <button
          type="button"
          className="primary"
          aria-disabled={remove.isPending || remove.isSuccess}
          onClick={() => {
            if (!remove.isPending && !remove.isSuccess) remove.mutate();
          }}
        >
          Delete my account
        </button>
        <Link className="secondary" href="/">
          Keep my account
        </Link>
      </p>
    </>
  );
}
