import Link from 'next/link';
import type { ReactNode } from 'react';
import { Wordmark } from '../../components/wordmark';

/** Pages to read: the privacy policy and the terms. Open to everybody, signed in or not. */
export default function InfoLayout({ children }: { children: ReactNode }) {
  return (
    <main className="info">
      <p className="account-brand">
        <Link href="/">
          <Wordmark />
        </Link>
      </p>
      {children}
      <p className="muted">
        <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link>
      </p>
    </main>
  );
}
