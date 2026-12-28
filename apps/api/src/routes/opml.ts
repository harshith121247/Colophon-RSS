/**
 * OPML import and export (ADR 0011). An upload is parsed at once, so a broken file is
 * refused with a reason; the feeds are then followed by the import worker, whose progress
 * arrives as `import` live events and through the status routes below.
 */
import {
  getImport,
  latestImport,
  listFolders,
  listSubscriptionViews,
  startImport,
  type CoreContext,
} from '@colophon/core';
import { importStatusSchema } from '@colophon/contracts';
import { DomainError } from '@colophon/core';
import {
  parseOpml,
  writeOpml,
  type OpmlExportFeed,
  type OpmlExportFolder,
} from '@colophon/feed-normalizer';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config';
import { requireAuth } from '../http';

const user = { auth: 'user' } as const;
const idParams = z.object({ id: z.uuid() });

/** What browsers and other apps label OPML files as (an unknown extension is often octet-stream). */
const OPML_TYPES = [
  'text/x-opml',
  'application/xml',
  'text/xml',
  'application/octet-stream',
  'text/plain',
];

export function registerOpmlRoutes(
  app: FastifyInstance,
  deps: {
    core: CoreContext;
    config: Pick<ApiConfig, 'QUOTA_MAX_OPML_BYTES' | 'QUOTA_MAX_OPML_ENTRIES'>;
  },
) {
  const { core, config } = deps;

  // The raw-file parsers apply only inside this scope, not to the JSON routes elsewhere.
  void app.register((scope, _opts, done) => {
    scope.addContentTypeParser(
      OPML_TYPES,
      { parseAs: 'buffer', bodyLimit: config.QUOTA_MAX_OPML_BYTES },
      (_request, body, next) => {
        next(null, body);
      },
    );

    scope.post(
      '/api/opml/import',
      {
        config: user,
        bodyLimit: config.QUOTA_MAX_OPML_BYTES,
        schema: { response: { 202: importStatusSchema } },
      },
      async (request, reply) => {
        const { userId } = requireAuth(request);
        const body = request.body;
        if (!Buffer.isBuffer(body) || body.length === 0) {
          throw new DomainError('invalid', 'Choose an OPML file to import.');
        }
        const parsed = parseOpml(body, request.headers['content-type'] ?? null);
        if (!parsed.ok) throw new DomainError('invalid', parsed.message);
        const job = await startImport(core, userId, parsed.feeds, config.QUOTA_MAX_OPML_ENTRIES);
        return reply.code(202).send(job);
      },
    );
    done();
  });

  app.get(
    '/api/opml/imports/latest',
    {
      config: user,
      schema: { response: { 200: z.object({ import: importStatusSchema.nullable() }) } },
    },
    async (request) => ({ import: await latestImport(core.db, requireAuth(request).userId) }),
  );

  app.get(
    '/api/opml/imports/:id',
    { config: user, schema: { params: idParams, response: { 200: importStatusSchema } } },
    async (request) => {
      const { id } = request.params as z.infer<typeof idParams>;
      return getImport(core.db, requireAuth(request).userId, id);
    },
  );

  app.get('/api/opml/export', { config: user }, async (request, reply) => {
    const { userId } = requireAuth(request);
    const [folders, subs] = await Promise.all([
      listFolders(core.db, userId),
      listSubscriptionViews(core.db, userId),
    ]);
    const feedsIn = new Map<string | null, OpmlExportFeed[]>();
    for (const s of subs) {
      const list = feedsIn.get(s.folderId) ?? [];
      list.push({ title: s.title, xmlUrl: s.feedUrl, htmlUrl: s.siteUrl });
      feedsIn.set(s.folderId, list);
    }
    const build = (parentId: string | null): OpmlExportFolder[] =>
      folders
        .filter((f) => f.parentId === parentId)
        .map((f) => ({ title: f.name, feeds: feedsIn.get(f.id) ?? [], folders: build(f.id) }));
    const body = writeOpml({
      title: 'Colophon subscriptions',
      createdAt: core.clock.now(),
      feeds: feedsIn.get(null) ?? [],
      folders: build(null),
    });
    return reply
      .type('text/x-opml; charset=utf-8')
      .header('content-disposition', 'attachment; filename="colophon-subscriptions.opml"')
      .send(body);
  });
}
