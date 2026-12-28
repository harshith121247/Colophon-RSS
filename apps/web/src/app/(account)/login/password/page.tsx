import type { Metadata } from 'next';
import { LoginForm } from './form';

export const metadata: Metadata = { title: 'Sign in with a password' };

export default async function PasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const note =
    (await searchParams).reset === '1'
      ? 'Your password is changed. Sign in with the new one.'
      : undefined;
  return <LoginForm note={note} />;
}
