import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { hasSession } from '../lib/session';
import { Reader } from '../reader/reader';
import { FrontPage } from './front';

export async function generateMetadata(): Promise<Metadata> {
  if (await hasSession()) return {};
  const title = 'Colophon: read what you love, then be done';
  const description =
    'New articles from the websites you like, together on one calm page that has an end. Free, without ads.';
  return { title: { absolute: title }, description, openGraph: { title, description } };
}

/** Readers go straight to their articles; everybody else sees what Colophon is. */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  if (query.verify === 'invalid') redirect('/login?verify=invalid');
  if (!(await hasSession())) return <FrontPage />;
  return <Reader welcome={query.verified === '1'} />;
}
