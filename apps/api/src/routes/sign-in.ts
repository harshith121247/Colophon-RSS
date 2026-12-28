/** Signing in without a password (ADR 0019): a link by email, or Google. */
import { timingSafeEqual } from 'node:crypto';
import {
  DomainError,
  createSession,
  deleteAccountByLink,
  endSession,
  getProfile,
  redeemSignInLink,
  requestAccountDeletion,
  requestSignInLink,
  signInWithGoogle,
} from '@colophon/core';
import {
  linkTokenSchema,
  profileSchema,
  signInLinkRequestSchema,
  timezoneSchema,
} from '@colophon/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clearSessionCookie, ipHash, messageSchema, requireAuth, setSessionCookie } from '../http';
import type { OutgoingMail } from '../mail/mailer';
import { deleteAccountEmail, fullEmail, signInEmail } from '../mail/templates';
import { googleAttemptSchema, type GoogleAttempt } from '../security/google';
import type { AuthRouteDeps } from './auth';

const GOOGLE_COOKIE = 'colophon_google';
const GOOGLE_PATH = '/api/auth/google';
const GOOGLE_MINUTES = 10;

const LINK_SENT = 'Check your inbox for a link that signs you in.';
const DELETE_SENT = 'We sent you a link to finish deleting your account.';

const startQuery = z.object({ timezone: timezoneSchema.optional().catch(undefined) });
const callbackQuery = z.object({
  code: z.string().min(1).max(2000).optional().catch(undefined),
  state: z.string().max(500).optional().catch(undefined),
});

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

function readAttempt(cookie: string | undefined): GoogleAttempt | null {
  try {
    return googleAttemptSchema.parse(
      JSON.parse(Buffer.from(cookie ?? '', 'base64url').toString('utf8')),
    );
  } catch {
    return null;
  }
}

export function registerSignInRoutes(
  app: FastifyInstance,
  deps: AuthRouteDeps & {
    deliver: (request: FastifyRequest, mail: OutgoingMail) => Promise<void>;
  },
): void {
  const { auth, config, limiter, rules, google, deliver } = deps;
  const origin = new URL(config.APP_ORIGIN).origin;
  const cookie = {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: GOOGLE_PATH,
  } as const;

  /** Always a brand-new session; one from an old cookie is ended. */
  async function startSession(request: FastifyRequest, reply: FastifyReply, userId: string) {
    const session = await createSession(auth, userId, {
      userAgent: request.headers['user-agent'] ?? null,
      ipHash: ipHash(request),
    });
    if (request.auth) await endSession(auth, request.auth.sessionId);
    setSessionCookie(reply, config, session.token, session.expiresAt);
  }

  app.post(
    '/api/auth/link',
    {
      config: { auth: 'public' },
      schema: { body: signInLinkRequestSchema, response: { 202: messageSchema } },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof signInLinkRequestSchema>;
      await limiter.consume(rules.linkIp, request.ip);
      await limiter.consume(rules.emailAddress, body.email.trim().toLowerCase());
      if (!(await deps.botCheck.isHuman(request))) {
        throw new DomainError('forbidden', 'Please complete the human check and try again.');
      }
      await limiter.consume(rules.allEmails, 'all');
      const link = await requestSignInLink(auth, body);
      // The same answer whoever asked: known, new, or turned away because we are full.
      await deliver(
        request,
        link
          ? signInEmail(link.email, `${origin}/sign-in?token=${link.token}`)
          : fullEmail(body.email),
      );
      return reply.code(202).send({ message: LINK_SENT });
    },
  );

  // A POST from our page, not the address in the email itself: mail programs that open links
  // to check them would use it up.
  app.post(
    '/api/auth/link/redeem',
    {
      config: { auth: 'public' },
      schema: { body: linkTokenSchema, response: { 200: profileSchema } },
    },
    async (request, reply) => {
      await limiter.consume(rules.loginIp, request.ip);
      const { token } = request.body as z.infer<typeof linkTokenSchema>;
      const userId = await redeemSignInLink(auth, token);
      await startSession(request, reply, userId);
      return getProfile(auth.db, userId);
    },
  );

  app.get(
    GOOGLE_PATH,
    { config: { auth: 'public' }, schema: { querystring: startQuery } },
    async (request, reply) => {
      if (!google) return reply.redirect(`${origin}/login?google=off`, 303);
      await limiter.consume(rules.loginIp, request.ip);
      const { timezone } = request.query as z.infer<typeof startQuery>;
      const { url, attempt } = google.begin(timezone);
      reply.setCookie(GOOGLE_COOKIE, Buffer.from(JSON.stringify(attempt)).toString('base64url'), {
        ...cookie,
        maxAge: GOOGLE_MINUTES * 60,
      });
      return reply.header('cache-control', 'no-store').redirect(url, 303);
    },
  );

  app.get(
    `${GOOGLE_PATH}/callback`,
    { config: { auth: 'public' }, schema: { querystring: callbackQuery } },
    async (request, reply) => {
      const back = (note: string) => reply.redirect(`${origin}/login?google=${note}`, 303);
      if (!google) return back('off');
      await limiter.consume(rules.loginIp, request.ip);
      const { code, state } = request.query as z.infer<typeof callbackQuery>;
      const attempt = readAttempt(request.cookies[GOOGLE_COOKIE]);
      reply.clearCookie(GOOGLE_COOKIE, cookie);
      // Only the browser that left for Google may come back, and only once.
      if (!attempt || state === undefined || !same(state, attempt.state)) return back('failed');
      if (code === undefined) return back('stopped');
      const account = await google.finish(code, attempt);
      if ('problem' in account) {
        request.log.warn({ problem: account.problem }, 'google sign-in failed');
        return back('failed');
      }
      const timezone = timezoneSchema.safeParse(attempt.timezone);
      let userId: string;
      try {
        userId = await signInWithGoogle(auth, account, timezone.data);
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        return back(err.code === 'forbidden' ? 'full' : 'link');
      }
      try {
        await startSession(request, reply, userId);
      } catch (err) {
        if (err instanceof DomainError) return back('blocked');
        throw err;
      }
      return reply.redirect(`${origin}/`, 303);
    },
  );

  app.post(
    '/api/me/delete-link',
    { config: { auth: 'user' }, schema: { response: { 202: messageSchema } } },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      await limiter.consume(rules.emailAddress, `delete:${userId}`);
      await limiter.consume(rules.allEmails, 'all');
      const { email, token } = await requestAccountDeletion(auth, userId);
      await deliver(request, deleteAccountEmail(email, `${origin}/delete-account?token=${token}`));
      return reply.code(202).send({ message: DELETE_SENT });
    },
  );

  app.post(
    '/api/auth/delete-account',
    { config: { auth: 'public' }, schema: { body: linkTokenSchema } },
    async (request, reply) => {
      await limiter.consume(rules.loginIp, request.ip);
      await deleteAccountByLink(auth, (request.body as z.infer<typeof linkTokenSchema>).token);
      clearSessionCookie(reply, config);
      return reply.code(204).send();
    },
  );
}
