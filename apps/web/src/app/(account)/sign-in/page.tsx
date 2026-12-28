import type { Metadata } from 'next';
import { Arrive } from './arrive';

export const metadata: Metadata = {
  title: 'Signing in',
  // The address holds a one-time secret: never pass it on to another site.
  referrer: 'no-referrer',
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return <Arrive token={typeof token === 'string' ? token : ''} />;
}
