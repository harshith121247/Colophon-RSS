// A stand-in for Google's sign-in: its "code" simply holds what the ID token should say.
// Test-only; nothing here reaches the internet.
import type { Clock } from '@colophon/contracts';
import type { FetchRequest, Fetcher } from '@colophon/fetcher';
import { createGoogleSignIn } from '../security/google';

export const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';

/** The code Google would hand back after somebody agreed. */
export const codeFor = (claims: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(claims)).toString('base64url');

export function fakeGoogle(origin: string, clock: Clock, authorizeUrl?: string) {
  const requests: FetchRequest[] = [];
  const fetcher: Fetcher = {
    fetch: (request) => {
      requests.push(request);
      const claims = {
        iss: 'https://accounts.google.com',
        aud: GOOGLE_CLIENT_ID,
        exp: Math.floor(clock.nowMs() / 1000) + 3600,
        email_verified: true,
        ...(JSON.parse(Buffer.from(request.form?.code ?? '', 'base64url').toString()) as Record<
          string,
          unknown
        >),
      };
      const token = ['{}', JSON.stringify(claims), 'signature']
        .map((part) => Buffer.from(part).toString('base64url'))
        .join('.');
      return Promise.resolve({
        kind: 'ok',
        status: 200,
        body: Buffer.from(JSON.stringify({ id_token: token })),
      } as never);
    },
  };
  const google = createGoogleSignIn({
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: 'test-secret',
    redirectUri: `${origin}/api/auth/google/callback`,
    fetcher,
    clock,
    ...(authorizeUrl ? { authorizeUrl } : {}),
  });
  return { google, requests };
}
