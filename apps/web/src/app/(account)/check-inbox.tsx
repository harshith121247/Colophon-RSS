'use client';

import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Shown after sign-up, and at sign-in while an address is still unconfirmed. */
export function ResendLink({ email }: { email: string }) {
  const resend = useMutation({
    mutationFn: () => api('POST', '/api/auth/verify/resend', { email }),
  });
  if (resend.isSuccess) {
    return <p role="status">We sent a new link. Only the newest one works.</p>;
  }
  return (
    <>
      <p>
        <button
          type="button"
          className="link"
          onClick={() => {
            if (!resend.isPending) resend.mutate();
          }}
        >
          {resend.isPending ? 'Sending…' : 'Send the link again'}
        </button>
      </p>
      {resend.isError && (
        <p className="problem" role="alert">
          {resend.error.message}
        </p>
      )}
    </>
  );
}
