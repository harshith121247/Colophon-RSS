import type { Metadata } from 'next';
import { ConfirmDelete } from './confirm';

export const metadata: Metadata = {
  title: 'Delete your account',
  // The address holds a one-time secret: never pass it on to another site.
  referrer: 'no-referrer',
};

export default async function DeleteAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return <ConfirmDelete token={typeof token === 'string' ? token : ''} />;
}
