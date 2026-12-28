import {
  deleteAccountRequestSchema,
  profileSchema,
  updateProfileRequestSchema,
  type UpdateProfileRequest,
} from '@colophon/contracts';
import {
  deleteAccount,
  exportAccount,
  getProfile,
  updateProfile,
  type AuthContext,
} from '@colophon/core';
import type { RateLimiter } from '@colophon/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { ApiConfig } from '../config';
import { clearSessionCookie, requireAuth } from '../http';
import type { RateRules } from '../rules';

export function registerMeRoutes(
  app: FastifyInstance,
  deps: { auth: AuthContext; config: ApiConfig; limiter: RateLimiter; rules: RateRules },
) {
  app.get(
    '/api/me',
    { config: { auth: 'user' }, schema: { response: { 200: profileSchema } } },
    async (request) => getProfile(deps.auth.db, requireAuth(request).userId),
  );

  app.patch(
    '/api/me',
    {
      config: { auth: 'user' },
      schema: { body: updateProfileRequestSchema, response: { 200: profileSchema } },
    },
    async (request) =>
      updateProfile(deps.auth, requireAuth(request).userId, request.body as UpdateProfileRequest),
  );

  app.get('/api/me/export', { config: { auth: 'user' } }, async (request, reply) => {
    const { userId } = requireAuth(request);
    // It reads a reader's whole library, so not over and over.
    await deps.limiter.consume(deps.rules.exportUser, userId);
    const data = await exportAccount(deps.auth, userId);
    return reply
      .header('content-disposition', 'attachment; filename="colophon-my-data.json"')
      .header('cache-control', 'no-store')
      .type('application/json')
      .send(JSON.stringify(data, null, 2));
  });

  app.delete(
    '/api/me',
    { config: { auth: 'user' }, schema: { body: deleteAccountRequestSchema } },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      // The same allowance as signing in: a stolen session must not allow endless guesses.
      await deps.limiter.consume(deps.rules.loginEmail, `user:${userId}`);
      const { password } = request.body as z.infer<typeof deleteAccountRequestSchema>;
      await deleteAccount(deps.auth, userId, password);
      clearSessionCookie(reply, deps.config);
      return reply.code(204).send();
    },
  );
}
