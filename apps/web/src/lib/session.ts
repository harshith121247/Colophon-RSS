import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from './cookies';

export async function hasSession(): Promise<boolean> {
  return (await cookies()).has(SESSION_COOKIE);
}

/** Sends visitors without a session to sign in, before anything is drawn. */
export async function requireSession(to = '/login') {
  if (!(await hasSession())) redirect(to);
}
