import type { Metadata } from 'next';
import { requireSession } from '../../lib/session';
import { SettingsScreen } from './settings';

export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage() {
  await requireSession();
  return <SettingsScreen />;
}
