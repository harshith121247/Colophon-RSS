import type { Metadata } from 'next';
import { requireSession } from '../../lib/session';
import { AdminScreen } from './admin';

export const metadata: Metadata = { title: 'Admin', robots: { index: false } };

/** The page itself holds no data; the API gives it only to admins. */
export default async function AdminPage() {
  await requireSession();
  return <AdminScreen />;
}
