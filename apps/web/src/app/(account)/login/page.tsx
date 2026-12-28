import type { Metadata } from 'next';
import { SignInForm } from './form';

export const metadata: Metadata = { title: 'Sign in' };

const NOTES: Record<string, string> = {
  'verify=invalid':
    'That confirmation link has expired or was already used. Enter your email and we’ll send you a link that signs you in.',
  'ended=1': 'You were signed out. Please sign in again.',
  'deleted=1': 'Your account and everything in it has been deleted.',
  'google=stopped': 'You weren’t signed in. Try Google again, or use your email.',
  'google=failed': 'Signing in with Google didn’t work this time. Try again, or use your email.',
  'google=link':
    'Google can’t confirm that this address is still yours. Enter it below and we’ll send you a link instead.',
  'google=full':
    'Colophon is full at the moment, so we can’t open new accounts. Please try again in a few weeks.',
  'google=blocked': 'This account has been blocked. Write to us if you think that is a mistake.',
  'google=off': 'Signing in with Google isn’t available here. Use your email instead.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const key = Object.entries(query)
    .map(([name, value]) => `${name}=${String(value)}`)
    .find((pair) => Object.hasOwn(NOTES, pair));
  return (
    <SignInForm
      note={key === undefined ? undefined : NOTES[key]}
      google={Boolean(process.env.GOOGLE_SIGN_IN)}
    />
  );
}
