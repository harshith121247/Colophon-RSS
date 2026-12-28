import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp } from './lib/csp';
import { SESSION_COOKIE } from './lib/cookies';

/**
 * Runs before every page: a fresh nonce and the CSP header. Next.js reads the nonce from the
 * request's CSP header and puts it on its own scripts (pages render dynamically for this).
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp({
    nonce,
    development: process.env.NODE_ENV === 'development',
    https: (process.env.APP_ORIGIN ?? '').startsWith('https://'),
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  // The front page has the same address; only the reader is worth keeping for offline use.
  if (request.nextUrl.pathname === '/' && request.cookies.has(SESSION_COOKIE))
    response.headers.set('x-colophon-reader', '1');
  return response;
}

export const config = {
  // Pages only: static assets and prefetches don't need a policy of their own.
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
