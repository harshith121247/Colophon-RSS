import type { Metadata } from 'next';
import { ResetForm } from './form';

export const metadata: Metadata = {
  title: 'Choose a new password',
  // The address holds a one-time secret: never pass it on to another site.
  referrer: 'no-referrer',
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return <ResetForm token={typeof token === 'string' ? token : ''} />;
}
