/**
 * Smart folders and live search checking (Phase 7, ADR 0012). Searching itself is `q=` on
 * `GET /api/entries`; smart folders are read there as `view=smart:<id>`.
 */
import {
  createSmartFolder,
  deleteSmartFolder,
  listSmartFolders,
  updateSmartFolder,
  type CoreContext,
} from '@colophon/core';
import {
  createSmartFolderSchema,
  queryCheckRequestSchema,
  queryCheckResponseSchema,
  smartFolderSchema,
  updateSmartFolderSchema,
} from '@colophon/contracts';
import { QuerySyntaxError, parseSearch, printSearch } from '@colophon/query-lang';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../http';

const user = { auth: 'user' } as const;
const idParams = z.object({ id: z.uuid() });

/** Whether a search reads: its standard form, or the problem and where it is. */
function checkSearch(q: string) {
  try {
    return { ok: true as const, normalized: printSearch(parseSearch(q)) };
  } catch (err) {
    if (!(err instanceof QuerySyntaxError)) throw err;
    return { ok: false as const, error: { message: err.message, start: err.start, end: err.end } };
  }
}

export function registerSearchRoutes(app: FastifyInstance, deps: { core: CoreContext }) {
  const { core } = deps;

  // For the smart-folder editor: answers on every keystroke, so it never fails the request.
  app.get(
    '/api/query/check',
    {
      config: user,
      schema: { querystring: queryCheckRequestSchema, response: { 200: queryCheckResponseSchema } },
    },
    (request) => {
      requireAuth(request);
      const { q } = request.query as z.infer<typeof queryCheckRequestSchema>;
      return Promise.resolve(checkSearch(q));
    },
  );

  app.get(
    '/api/smart-folders',
    {
      config: user,
      schema: { response: { 200: z.object({ smartFolders: z.array(smartFolderSchema) }) } },
    },
    async (request) => ({
      smartFolders: await listSmartFolders(core.db, requireAuth(request).userId),
    }),
  );

  app.post(
    '/api/smart-folders',
    {
      config: user,
      schema: { body: createSmartFolderSchema, response: { 201: smartFolderSchema } },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createSmartFolderSchema>;
      return reply.code(201).send(await createSmartFolder(core, requireAuth(request).userId, body));
    },
  );

  app.patch(
    '/api/smart-folders/:id',
    {
      config: user,
      schema: {
        params: idParams,
        body: updateSmartFolderSchema,
        response: { 200: smartFolderSchema },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof updateSmartFolderSchema>;
      return updateSmartFolder(core, requireAuth(request).userId, id, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.query === undefined ? {} : { query: body.query }),
      });
    },
  );

  app.delete(
    '/api/smart-folders/:id',
    { config: user, schema: { params: idParams } },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      await deleteSmartFolder(core, requireAuth(request).userId, id);
      return reply.code(204).send();
    },
  );
}
