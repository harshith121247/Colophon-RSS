import type { ReactNode } from 'react';
import { Wordmark } from '../../components/wordmark';

export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <main className="account">
      <p className="account-brand">
        <Wordmark />
      </p>
      {children}
    </main>
  );
}
