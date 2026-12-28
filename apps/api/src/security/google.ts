/**
 * "Continue with Google" (ADR 0019): OpenID Connect's authorization code flow with state,
 * nonce and PKCE. We ask only for the email address and the name, and keep no Google token.
 */
import { createHash } from 'node:crypto';
import type { Clock } from '@colophon/contracts';
import { generateToken, type GoogleAccount } from '@colophon/core';
import type { Fetcher } from '@colophon/fetcher';
import { z } from 'zod';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
/** Allows for clocks that differ a little. */
const SKEW_MS = 60_000;

/** Kept in the visitor's own browser between leaving for Google and coming back. */
export const googleAttemptSchema = z.object({
  state: z.string().min(20),
  nonce: z.string().min(20),
  verifier: z.string().min(20),
  timezone: z.string().max(100).optional(),
});
export type GoogleAttempt = z.infer<typeof googleAttemptSchema>;

const tokenAnswer = z.object({ id_token: z.string() });
const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1).max(255),
  email: z.email().max(254),
  email_verified: z.union([z.boolean(), z.stringbool()]),
  /** The organisation's domain, for addresses Google runs for a company or school. */
  hd: z.string().optional(),
  name: z.string().optional(),
});

export interface GoogleSignIn {
  begin(timezone?: string): { url: string; attempt: GoogleAttempt };
  /** Who came back, or why it can't be trusted. Never throws. */
  finish(code: string, attempt: GoogleAttempt): Promise<GoogleAccount | { problem: string }>;
}

function readClaims(idToken: string): unknown {
  try {
    return JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function createGoogleSignIn(options: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetcher: Fetcher;
  clock: Clock;
  /** Tests send the browser to a stand-in instead. */
  authorizeUrl?: string;
}): GoogleSignIn {
  const { clientId, clientSecret, redirectUri, fetcher, clock } = options;
  return {
    begin(timezone) {
      const attempt: GoogleAttempt = {
        state: generateToken(),
        nonce: generateToken(),
        verifier: generateToken(),
        ...(timezone ? { timezone } : {}),
      };
      const url = new URL(options.authorizeUrl ?? AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state: attempt.state,
        nonce: attempt.nonce,
        code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      return { url: url.href, attempt };
    },

    async finish(code, attempt) {
      const answer = await fetcher.fetch({
        url: TOKEN_URL,
        accept: 'application/json',
        maxBodyBytes: 64 * 1024,
        form: {
          grant_type: 'authorization_code',
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          code_verifier: attempt.verifier,
        },
      });
      if (answer.kind !== 'ok') {
        return { problem: `token request: ${answer.kind === 'error' ? answer.message : '304'}` };
      }
      let body: unknown;
      try {
        body = JSON.parse(answer.body.toString('utf8'));
      } catch {
        return { problem: 'token answer is not JSON' };
      }
      const token = tokenAnswer.safeParse(body);
      if (!token.success) return { problem: 'token answer has no id_token' };
      // It came straight from Google over TLS, which vouches for it in place of its signature
      // (OpenID Connect Core 3.1.3.7, point 6). Everything it says is still checked.
      const claims = claimsSchema.safeParse(readClaims(token.data.id_token));
      if (!claims.success) return { problem: 'id_token is not as expected' };
      const { iss, aud, exp, nonce, sub, email, email_verified, hd, name } = claims.data;
      if (!ISSUERS.has(iss)) return { problem: 'id_token from another issuer' };
      if (aud !== clientId) return { problem: 'id_token for another app' };
      if (exp * 1000 + SKEW_MS < clock.nowMs()) return { problem: 'id_token has expired' };
      if (nonce !== attempt.nonce) return { problem: 'id_token for another attempt' };
      const atGmail = /@(?:gmail|googlemail)\.com$/i.test(email);
      return {
        subject: sub,
        email,
        ownsAddress: email_verified && (atGmail || hd !== undefined),
        name: name ?? null,
      };
    },
  };
}
