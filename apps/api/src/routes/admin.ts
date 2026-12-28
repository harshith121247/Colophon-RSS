/**
 * The admin page's routes (ADR 0018). Every one declares `auth: 'admin'`: anyone else is told
 * the page doesn't exist. What an admin changes is written to the log, with who did it.
 */
import {
  HEALTH_REPORT_KEY,
  adminFeedSchema,
  adminOverviewSchema,
  adminSearchSchema,
  adminUpdateFeedSchema,
  adminUpdateUserSchema,
  adminUserSchema,
  healthReportSchema,
  type HealthReport,
} from '@colophon/contracts';
import {
  findFeeds,
  findUsers,
  platformNumbers,
  updateFeedAsAdmin,
  updateUserAsAdmin,
  type CoreContext,
} from '@colophon/core';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { ApiConfig } from '../config';
import { requireAuth } from '../http';

const admin = { auth: 'admin' } as const;
const userParams = z.object({ id: z.uuid() });
const feedParams = z.object({ id: z.coerce.number().int().positive() });
type Search = z.infer<typeof adminSearchSchema>;

/** What the worker last found out about the server, if it has looked. */
export async function readHealth(redis: Redis): Promise<HealthReport | null> {
  const text = await redis.get(HEALTH_REPORT_KEY);
  if (text === null) return null;
  return healthReportSchema.parse(JSON.parse(text));
}

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    core: CoreContext;
    config: ApiConfig;
    redis: Redis;
    slowestTypicalMs: () => Promise<number | null>;
  },
) {
  const { core } = deps;

  app.get(
    '/api/admin/overview',
    { config: admin, schema: { response: { 200: adminOverviewSchema } } },
    async () => ({
      health: await readHealth(deps.redis),
      maxAccounts: deps.config.MAX_ACCOUNTS ?? null,
      slowestTypicalMs: await deps.slowestTypicalMs(),
      ...(await platformNumbers(core)),
    }),
  );

  app.get(
    '/api/admin/users',
    {
      config: admin,
      schema: {
        querystring: adminSearchSchema,
        response: { 200: z.object({ users: z.array(adminUserSchema) }) },
      },
    },
    async (request) => ({ users: await findUsers(core.db, (request.query as Search).q) }),
  );

  app.patch(
    '/api/admin/users/:id',
    {
      config: admin,
      schema: {
        params: userParams,
        body: adminUpdateUserSchema,
        response: { 200: adminUserSchema },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { id } = request.params as z.infer<typeof userParams>;
      const change = request.body as z.infer<typeof adminUpdateUserSchema>;
      const user = await updateUserAsAdmin(core, userId, id, change);
      request.log.info({ adminId: userId, userId: id, change }, 'account changed by an admin');
      return user;
    },
  );

  app.get(
    '/api/admin/feeds',
    {
      config: admin,
      schema: {
        querystring: adminSearchSchema,
        response: { 200: z.object({ feeds: z.array(adminFeedSchema) }) },
      },
    },
    async (request) => ({ feeds: await findFeeds(core.db, (request.query as Search).q) }),
  );

  app.post(
    '/api/admin/feeds/:id',
    { config: admin, schema: { params: feedParams, body: adminUpdateFeedSchema } },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof feedParams>;
      const { action } = request.body as z.infer<typeof adminUpdateFeedSchema>;
      await updateFeedAsAdmin(core, id, action);
      request.log.info(
        { adminId: requireAuth(request).userId, feedId: id, action },
        'feed changed by an admin',
      );
      return reply.code(204).send();
    },
  );
}
