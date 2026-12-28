/**
 * Request-level security, applied to every route:
 * 1. Route registry: every /api route must declare `config.auth` ('public' | 'user' | 'admin').
 * 2. CSRF: state-changing requests must come from our own origin.
 * 3. Session: resolves the cookie, refreshes it when renewed, enforces `auth: 'user'`.
 * 4. General API rate limit per user (or per IP when signed out).
 */
import { authenticateSession, DomainError, isAdmin, type AuthContext } from '@colophon/core';
import type { RateLimiter } from '@colophon/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../config';
import { SESSION_COOKIE, clearSessionCookie, setSessionCookie } from '../http';
import type { RateRules } from '../rules';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function requestOrigin(request: FastifyRequest): string | null {
  const origin = request.headers.origin;
  if (origin && origin !== 'null') return origin;
  const referer = request.headers.referer;
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return 'invalid';
    }
  }
  return null;
}

export interface SecurityDeps {
  auth: AuthContext;
  config: ApiConfig;
  limiter: RateLimiter;
  rules: RateRules;
}

export function registerSecurityHooks(app: FastifyInstance, deps: SecurityDeps): void {
  const allowedOrigin = new URL(deps.config.APP_ORIGIN).origin;
  app.decorateRequest('auth', null);

  // 1. Fail fast at startup if a route forgets to declare its access level.
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/') && route.config?.auth === undefined) {
      throw new Error(`Route ${route.method.toString()} ${route.url} must declare config.auth`);
    }
  });

  // 2. CSRF. SameSite=Lax already stops most cross-site requests; this closes the rest.
  //    A mismatched Origin is always refused. A missing Origin is allowed only when the
  //    request carries no session cookie (e.g. a script signing up), since then there is
  //    no ambient credential to abuse.
  app.addHook('onRequest', (request, _reply, done) => {
    if (SAFE_METHODS.has(request.method) || !request.url.startsWith('/api/')) {
      done();
      return;
    }
    const origin = requestOrigin(request);
    const hasSessionCookie = (request.headers.cookie ?? '').includes(`${SESSION_COOKIE}=`);
    if (origin ? origin !== allowedOrigin : hasSessionCookie) {
      done(
        new DomainError('forbidden', 'This request was blocked because it came from another site.'),
      );
      return;
    }
    done();
  });

  // 3 + 4. Session and general rate limit (after cookies are parsed), before input
  // validation: signed-out callers learn nothing about a route, and invalid requests count
  // against the limit too.
  app.addHook('preValidation', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      const session = await authenticateSession(deps.auth, token);
      if (session) {
        request.auth = { userId: session.userId, sessionId: session.sessionId };
        if (session.renewed) setSessionCookie(reply, deps.config, token, session.expiresAt);
      } else {
        clearSessionCookie(reply, deps.config);
      }
    }

    const config = request.routeOptions.config;
    if (config.auth !== 'public' && config.auth !== undefined && !request.auth) {
      throw new DomainError('unauthorized', 'Please sign in.');
    }
    if (request.url.startsWith('/api/') && !config.skipApiRateLimit) {
      const key = request.auth ? `user:${request.auth.userId}` : `ip:${request.ip}`;
      await deps.limiter.consume(deps.rules.api, key);
    }
    // Asked every time, so taking the right away works at once. Others learn nothing.
    if (
      config.auth === 'admin' &&
      !(request.auth && (await isAdmin(deps.auth.db, request.auth.userId)))
    ) {
      throw new DomainError('not_found', 'Route not found');
    }
  });
}
