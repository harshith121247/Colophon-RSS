import { connection } from 'next/server';

/** Where people write to us. Read when a page is drawn, so the server's settings decide. */
export async function contactEmail(): Promise<string> {
  await connection();
  return process.env.CONTACT_EMAIL ?? 'hello@example.com';
}
