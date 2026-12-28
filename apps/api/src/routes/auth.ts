import {
  DomainError,
  authenticate,
  changePassword,
  createSession,
  endAllSessions,
  endSession,
  getProfile,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  signUp,
  verifyEmail,
  type AuthContext,
} from '@colophon/core';
import {
  changePasswordRequestSchema,
  emailRequestSchema,
  loginRequestSchema,
  profileSchema,
  resetPasswordRequestSchema,
  signupRequestSchema,
} from '@colophon/contracts';
import type { RateLimiter } from '@colophon/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  ipHash,
  messageSchema,
  requireAuth,
  setSessionCookie,
} from '../http';
import type { Mailer, OutgoingMail } from '../mail/mailer';
import { alreadyRegisteredEmail, passwordResetEmail, verificationEmail } from '../mail/templates';
import type { RateRules } from '../rules';
import type { BotCheck } from '../security/bot-check';
import type { GoogleSignIn } from '../security/google';
import { registerSignInRoutes } from './sign-in';

export interface AuthRouteDeps {
  auth: AuthContext;
  config: ApiConfig;
  limiter: RateLimiter;
  rules: RateRules;
  mailer: Mailer;
  botCheck: BotCheck;
  /** Undefined when this server has no Google key: the button isn't shown either. */
  google: GoogleSignIn | undefined;
}

const verifyQuery = z.object({ token: z.string().min(1).max(200) });

const CHECK_INBOX = 'Check your inbox for a link to confirm your email address.';
const RESET_SENT = 'If an account exists for that email, we sent a link to reset the password.';
const RESEND_SENT = 'If that email needs confirming, we sent a new link.';

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const { auth, config, limiter, rules, mailer } = deps;
  const origin = new URL(config.APP_ORIGIN).origin;
  const emailKey = (email: string) => email.trim().toLowerCase();

  /** Sends email without failing the request: the user can always ask again. */
  async function deliver(request: FastifyRequest, mail: OutgoingMail) {
    try {
      await mailer.send(mail);
    } catch (err) {
      request.log.error({ err, subject: mail.subject }, 'email delivery failed');
    }
  }

  registerSignInRoutes(app, { ...deps, deliver });

  async function requireHuman(request: FastifyRequest) {
    if (!(await deps.botCheck.isHuman(request))) {
      throw new DomainError('forbidden', 'Please complete the human check and try again.');
    }
  }

  app.post(
    '/api/auth/signup',
    {
      config: { auth: 'public' },
      schema: { body: signupRequestSchema, response: { 201: messageSchema } },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof signupRequestSchema>;
      await limiter.consume(rules.signupIp, request.ip);
      await requireHuman(request);
      // Before the account exists: without its email nobody could confirm it.
      await limiter.consume(rules.allEmails, 'all');
      try {
        const { verificationToken } = await signUp(auth, body);
        const url = `${origin}/api/auth/verify?token=${verificationToken}`;
        await deliver(request, verificationEmail(body.email, url));
      } catch (err) {
        if (!(err instanceof DomainError && err.code === 'conflict')) throw err;
        // Don't reveal that the address is registered; tell its owner by email instead.
        await limiter.consume(rules.emailAddress, emailKey(body.email));
        await deliver(request, alreadyRegisteredEmail(body.email, `${origin}/`));
      }
      return reply.code(201).send({ message: CHECK_INBOX });
    },
  );

  app.get(
    '/api/auth/verify',
    { config: { auth: 'public' }, schema: { querystring: verifyQuery } },
    async (request, reply) => {
      const { token } = request.query as z.infer<typeof verifyQuery>;
      await limiter.consume(rules.loginIp, request.ip);
      try {
        const userId = await verifyEmail(auth, token);
        const session = await createSession(auth, userId, {
          userAgent: request.headers['user-agent'] ?? null,
          ipHash: ipHash(request),
        });
        setSessionCookie(reply, config, session.token, session.expiresAt);
        return await reply.redirect(`${origin}/?verified=1`, 303);
      } catch (err) {
        if (err instanceof DomainError && err.code === 'invalid') {
          return reply.redirect(`${origin}/?verify=invalid`, 303);
        }
        throw err;
      }
    },
  );

  app.post(
    '/api/auth/verify/resend',
    {
      config: { auth: 'public' },
      schema: { body: emailRequestSchema, response: { 202: messageSchema } },
    },
    async (request, reply) => {
      const { email } = request.body as z.infer<typeof emailRequestSchema>;
      await limiter.consume(rules.loginIp, request.ip);
      await limiter.consume(rules.emailAddress, emailKey(email));
      const result = await resendVerification(auth, email);
      if (result) {
        await limiter.consume(rules.allEmails, 'all');
        const url = `${origin}/api/auth/verify?token=${result.token}`;
        await deliver(request, verificationEmail(result.user.email, url));
      }
      return reply.code(202).send({ message: RESEND_SENT });
    },
  );

  app.post(
    '/api/auth/login',
    {
      config: { auth: 'public' },
      schema: { body: loginRequestSchema, response: { 200: profileSchema } },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof loginRequestSchema>;
      await limiter.consume(rules.loginIp, request.ip);
      await limiter.consume(rules.loginEmail, emailKey(body.email));
      const user = await authenticate(auth, body);
      // Always a brand-new session; any session from an old cookie is ended.
      if (request.auth) await endSession(auth, request.auth.sessionId);
      const session = await createSession(auth, user.id, {
        userAgent: request.headers['user-agent'] ?? null,
        ipHash: ipHash(request),
      });
      setSessionCookie(reply, config, session.token, session.expiresAt);
      return getProfile(auth.db, user.id);
    },
  );

  app.post('/api/auth/logout', { config: { auth: 'user' } }, async (request, reply) => {
    await endSession(auth, requireAuth(request).sessionId);
    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });

  app.post('/api/auth/logout-all', { config: { auth: 'user' } }, async (request, reply) => {
    await endAllSessions(auth, requireAuth(request).userId);
    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });

  app.post(
    '/api/auth/password/forgot',
    {
      config: { auth: 'public' },
      schema: { body: emailRequestSchema, response: { 202: messageSchema } },
    },
    async (request, reply) => {
      const { email } = request.body as z.infer<typeof emailRequestSchema>;
      await limiter.consume(rules.loginIp, request.ip);
      await limiter.consume(rules.emailAddress, emailKey(email));
      await requireHuman(request);
      const result = await requestPasswordReset(auth, email);
      if (result) {
        await limiter.consume(rules.allEmails, 'all');
        const url = `${origin}/reset-password?token=${result.token}`;
        await deliver(request, passwordResetEmail(result.user.email, url));
      }
      return reply.code(202).send({ message: RESET_SENT });
    },
  );

  app.post(
    '/api/auth/password/reset',
    { config: { auth: 'public' }, schema: { body: resetPasswordRequestSchema } },
    async (request, reply) => {
      const { token, password } = request.body as z.infer<typeof resetPasswordRequestSchema>;
      await limiter.consume(rules.loginIp, request.ip);
      await resetPassword(auth, token, password);
      if (request.cookies[SESSION_COOKIE]) clearSessionCookie(reply, config);
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/auth/password/change',
    { config: { auth: 'user' }, schema: { body: changePasswordRequestSchema } },
    async (request, reply) => {
      const { userId, sessionId } = requireAuth(request);
      // The same allowance as signing in: a stolen session must not allow endless guesses.
      await limiter.consume(rules.loginEmail, `user:${userId}`);
      const body = request.body as z.infer<typeof changePasswordRequestSchema>;
      await changePassword(auth, { userId, sessionId, ...body });
      return reply.code(204).send();
    },
  );
}
