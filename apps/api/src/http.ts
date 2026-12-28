/**
 * HTTP plumbing shared by all routes: Zod validation, the error envelope, cookies, and
 * small helpers.
 */
import { createHash } from 'node:crypto';
import { DomainError } from '@colophon/core';
import { QueryError } from '@colophon/query-lang';
import { QuotaExceeded, RateLimitExceeded } from '@colophon/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { ApiConfig } from './config';

export const SESSION_COOKIE = 'colophon_session';

/** Consistent error envelope for every non-2xx JSON response. */
export interface ErrorBody {
  /** `requestId` matches the `x-request-id` header and the server log, for support. */
  error: { code: string; message: string; requestId: string };
}

const DOMAIN_STATUS: Record<DomainError['code'], number> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

/** Readable message from the first Zod issue, e.g. "email: Invalid email address". */
function zodMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'The request is invalid.';
  const field = issue.path.map(String).join('.');
  return field ? `${field}: ${issue.message}` : issue.message;
}

/**
 * Wires Zod into Fastify. Inputs that fail validation become `invalid` (400) with a readable
 * message; responses are parsed through their schema, so fields not in the schema (such as a
 * password hash) can never leak.
 */
export function useZod(app: FastifyInstance): void {
  app.setValidatorCompiler(({ schema }) => (data) => {
    const result = (schema as ZodType).safeParse(data);
    return result.success
      ? { value: result.data }
      : { error: new DomainError('invalid', zodMessage(result.error)) };
  });
  app.setSerializerCompiler(
    ({ schema }) =>
      (data) =>
        JSON.stringify((schema as ZodType).parse(data)),
  );
}

export interface ErrorHooks {
  /** Called when a quota refuses a request, e.g. to count it in metrics. */
  quotaExceeded?: (quota: string) => void;
}

/** Maps typed errors to HTTP statuses and the error envelope. Never leaks internals. */
export function useErrorHandler(app: FastifyInstance, hooks: ErrorHooks = {}): void {
  app.setErrorHandler((err: unknown, request, reply) => {
    const send = (status: number, code: string, message: string) => {
      const body: ErrorBody = { error: { code, message, requestId: request.id } };
      return reply.code(status).type('application/json').send(JSON.stringify(body));
    };
    if (err instanceof DomainError) return send(DOMAIN_STATUS[err.code], err.code, err.message);
    if (err instanceof QueryError) return send(400, 'invalid', err.message);
    if (err instanceof RateLimitExceeded) {
      reply.header('retry-after', String(Math.ceil(err.retryAfterMs / 1000)));
      return send(429, err.code, err.message);
    }
    if (err instanceof QuotaExceeded) {
      hooks.quotaExceeded?.(err.quota);
      return send(429, err.code, err.message);
    }

    const status =
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      typeof err.statusCode === 'number'
        ? err.statusCode
        : 500;
    if (status === 413) return send(413, 'too_large', 'That upload is too large.');
    if (status < 500) {
      const message = err instanceof Error ? err.message : 'Bad request';
      return send(status, status === 404 ? 'not_found' : 'bad_request', message);
    }
    request.log.error({ err }, 'request failed');
    return send(500, 'internal', 'Something went wrong on our side. Please try again.');
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ErrorBody = {
      error: { code: 'not_found', message: 'Route not found', requestId: request.id },
    };
    return reply.code(404).send(body);
  });
}

export function setSessionCookie(
  reply: FastifyReply,
  config: ApiConfig,
  token: string,
  expires: Date,
) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    expires,
  });
}

export function clearSessionCookie(reply: FastifyReply, config: ApiConfig) {
  reply.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
  });
}

/** Hashed client IP: enough to tell sessions apart without storing raw addresses. */
export function ipHash(request: FastifyRequest): string {
  return createHash('sha256').update(request.ip).digest('hex').slice(0, 32);
}

/** The signed-in user; only call on routes declared `auth: 'user'`. */
export function requireAuth(request: FastifyRequest) {
  if (!request.auth) throw new DomainError('unauthorized', 'Please sign in.');
  return request.auth;
}

/** Shared schemas. */
export const messageSchema = z.object({ message: z.string() });
