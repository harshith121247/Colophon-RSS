'use client';

import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, isSignedOut } from '../lib/api';
import { forgetOffline, startOffline } from '../lib/offline';

/** A session can end while a page is open (signed out elsewhere): start again at sign-in. */
function leaveIfSignedOut(error: unknown) {
  if (isSignedOut(error))
    void forgetOffline().then(() => {
      location.replace('/login?ended=1');
    });
}

function createClient() {
  return new QueryClient({
    // Loading only. Forms show their own errors: a wrong password also answers 401.
    queryCache: new QueryCache({ onError: leaveIfSignedOut }),
    defaultOptions: {
      queries: {
        // Asked even without a connection: the service worker may have the answer.
        networkMode: 'offlineFirst',
        staleTime: 30_000,
        // Only trouble on the way or on our side is worth another try.
        retry: (count, error) =>
          count < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
      },
      // Forms say at once that there is no connection, rather than waiting for one.
      mutations: { networkMode: 'always' },
    },
  });
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(createClient);
  useEffect(() => {
    void startOffline();
  }, []);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
