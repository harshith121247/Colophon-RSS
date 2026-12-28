/**
 * The reader's library: subscriptions (with feed discovery), folders and tags. Every route
 * is signed-in only and every core call is scoped to the signed-in user, so another user's
 * ids simply come back as not found.
 */
import {
  DomainError,
  createFolder,
  createTag,
  deleteFolder,
  deleteTag,
  findOrCreateFeed,
  feedsWritingAbout,
  followMany,
  followedFeedIds,
  getSubscriptionView,
  listFolders,
  listSubscriptionViews,
  listTags,
  moveSubscription,
  recentImages,
  renameFolder,
  renameSubscription,
  renameTag,
  retryFeed,
  setEntryTags,
  subscribe,
  unsubscribe,
  type CoreContext,
  type SubscriptionView,
} from '@colophon/core';
import {
  CATALOG,
  FEATURED_TOPICS,
  TOPIC_GROUPS,
  TOPIC_WORDS,
  catalogResponseSchema,
  createFolderSchema,
  discoverRequestSchema,
  discoverResponseSchema,
  entryTagsSchema,
  folderSchema,
  followCatalogRequestSchema,
  followCatalogResponseSchema,
  renameSchema,
  subscribeRequestSchema,
  subscribeResponseSchema,
  subscriptionSchema,
  tagNameSchema,
  tagSchema,
  updateSubscriptionSchema,
  writingAboutQuerySchema,
  writingAboutResponseSchema,
} from '@colophon/contracts';
import type { RateLimiter } from '@colophon/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Resolver } from '../feeds/resolve';
import { requireAuth } from '../http';
import { knownCatalog, openOffers } from '../offers';
import { pictureSigner } from '../images/picture';
import type { RateRules } from '../rules';

const idParams = z.object({ id: z.uuid() });
const entryParams = z.object({ id: z.coerce.number().int().positive() });
const user = { auth: 'user' } as const;

export interface LibraryDeps {
  core: CoreContext;
  /** Turns an outside picture's address into one of ours (createImageSigner). */
  signImage: (url: string) => string | null;
  resolver: Resolver;
  limiter: RateLimiter;
  rules: RateRules;
}

export function registerLibraryRoutes(app: FastifyInstance, deps: LibraryDeps) {
  const { core } = deps;

  /** Looking up an address fetches it, so each user gets a modest hourly allowance. */
  async function resolve(userId: string, url: string) {
    await deps.limiter.consume(deps.rules.discoverUser, userId);
    return deps.resolver.resolve(url);
  }

  const withIcon = ({ iconUrl, ...view }: SubscriptionView) => ({
    ...view,
    icon: iconUrl === null ? null : deps.signImage(iconUrl),
  });

  // ---- The catalog: websites to pick from ----

  app.get(
    '/api/catalog',
    { config: user, schema: { response: { 200: catalogResponseSchema } } },
    async (request) => {
      const { userId } = requireAuth(request);
      const known = await knownCatalog(core);
      const followed = new Set(await followedFeedIds(core.db, userId));
      const topics = await Promise.all(
        CATALOG.map(async (topic) => {
          const sites = topic.sites
            .map((site) => ({ site, feed: known.get(site.feedUrl) }))
            // A website whose feed stopped working is not offered.
            .filter(({ feed }) => !feed?.broken);
          const featured = FEATURED_TOPICS.includes(topic.id);
          return {
            id: topic.id,
            name: topic.name,
            words: TOPIC_WORDS[topic.id] ?? '',
            featured,
            images: featured
              ? (
                  await recentImages(
                    core,
                    sites.flatMap(({ feed }) => (feed ? [feed.feedId] : [])),
                  )
                )
                  .map(pictureSigner(deps.signImage))
                  .filter((image) => image !== null)
              : [],
            sites: sites.map(({ site, feed }) => ({
              id: site.id,
              title: site.title,
              about: site.about,
              icon: feed?.iconUrl ? deps.signImage(feed.iconUrl) : null,
              following: feed !== undefined && followed.has(feed.feedId),
            })),
          };
        }),
      );
      return {
        groups: TOPIC_GROUPS.map((g) => ({ name: g.name, topics: [...g.topics] })),
        topics: topics.filter((t) => t.sites.length > 0),
      };
    },
  );

  app.get(
    '/api/catalog/writing-about',
    {
      config: user,
      schema: {
        querystring: writingAboutQuerySchema,
        response: { 200: writingAboutResponseSchema },
      },
    },
    async (request) => {
      const { q } = request.query as z.infer<typeof writingAboutQuerySchema>;
      const offers = await openOffers(core);
      const feedIds = [...offers].filter(([, o]) => !o.feed.broken).map(([feedId]) => feedId);
      const found = await feedsWritingAbout(core, { feedIds, words: q, limit: 12 });
      return {
        sites: found.flatMap(({ feedId, article }) => {
          const offer = offers.get(feedId);
          return offer ? [{ id: offer.site.id, article }] : [];
        }),
      };
    },
  );

  app.post(
    '/api/catalog/follow',
    {
      config: user,
      schema: {
        body: followCatalogRequestSchema,
        response: { 200: followCatalogResponseSchema },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { sites, folder } = request.body as z.infer<typeof followCatalogRequestSchema>;
      const wanted = new Set(sites);
      const picks = CATALOG.flatMap((topic) =>
        topic.sites
          .filter((site) => wanted.has(site.id))
          .map((site) => ({
            url: site.feedUrl,
            title: site.title,
            folder:
              folder.kind === 'topics'
                ? { name: topic.name }
                : folder.kind === 'new'
                  ? { name: folder.name }
                  : folder.kind === 'existing'
                    ? { id: folder.id }
                    : null,
          })),
      );
      if (picks.length !== wanted.size)
        throw new DomainError('invalid', 'One of those websites is no longer in the list.');
      return followMany(core, userId, picks);
    },
  );

  // ---- Subscriptions ----

  app.get(
    '/api/subscriptions',
    {
      config: user,
      schema: { response: { 200: z.object({ subscriptions: z.array(subscriptionSchema) }) } },
    },
    async (request) => ({
      subscriptions: (await listSubscriptionViews(core.db, requireAuth(request).userId)).map(
        withIcon,
      ),
    }),
  );

  app.post(
    '/api/subscriptions/discover',
    {
      config: user,
      schema: { body: discoverRequestSchema, response: { 200: discoverResponseSchema } },
    },
    async (request) => {
      const { url } = request.body as z.infer<typeof discoverRequestSchema>;
      return resolve(requireAuth(request).userId, url);
    },
  );

  app.post(
    '/api/subscriptions',
    {
      config: user,
      schema: {
        body: subscribeRequestSchema,
        response: { 200: subscribeResponseSchema, 201: subscribeResponseSchema },
      },
    },
    async (request, reply) => {
      const { userId } = requireAuth(request);
      const body = request.body as z.infer<typeof subscribeRequestSchema>;
      const found = await resolve(userId, body.url);
      if (found.kind === 'choices') return reply.code(200).send(found);
      // New feeds are due at once, so the scheduler fetches them within seconds.
      const feed = await findOrCreateFeed(core, found.feed.url);
      const sub = await subscribe(core, userId, {
        feedId: feed.id,
        folderId: body.folderId ?? null,
        customTitle: body.title ?? null,
      });
      return reply.code(201).send({
        kind: 'subscribed',
        subscription: withIcon(await getSubscriptionView(core.db, userId, sub.id)),
      });
    },
  );

  app.patch(
    '/api/subscriptions/:id',
    {
      config: user,
      schema: {
        params: idParams,
        body: updateSubscriptionSchema,
        response: { 200: subscriptionSchema },
      },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof updateSubscriptionSchema>;
      if (body.title !== undefined) await renameSubscription(core, userId, id, body.title);
      if (body.folderId !== undefined) await moveSubscription(core, userId, id, body.folderId);
      return withIcon(await getSubscriptionView(core.db, userId, id));
    },
  );

  app.delete(
    '/api/subscriptions/:id',
    { config: user, schema: { params: idParams } },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      await unsubscribe(core, requireAuth(request).userId, id);
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/subscriptions/:id/retry',
    { config: user, schema: { params: idParams, response: { 200: subscriptionSchema } } },
    async (request) => {
      const { userId } = requireAuth(request);
      const { id } = request.params as z.infer<typeof idParams>;
      await retryFeed(core, userId, id);
      return withIcon(await getSubscriptionView(core.db, userId, id));
    },
  );

  // ---- Folders ----

  app.get(
    '/api/folders',
    { config: user, schema: { response: { 200: z.object({ folders: z.array(folderSchema) }) } } },
    async (request) => ({ folders: await listFolders(core.db, requireAuth(request).userId) }),
  );

  app.post(
    '/api/folders',
    { config: user, schema: { body: createFolderSchema, response: { 201: folderSchema } } },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createFolderSchema>;
      const folder = await createFolder(core, requireAuth(request).userId, body);
      return reply.code(201).send(folder);
    },
  );

  app.patch(
    '/api/folders/:id',
    {
      config: user,
      schema: { params: idParams, body: renameSchema, response: { 200: folderSchema } },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const { name } = request.body as z.infer<typeof renameSchema>;
      return renameFolder(core, requireAuth(request).userId, id, name);
    },
  );

  app.delete(
    '/api/folders/:id',
    { config: user, schema: { params: idParams } },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      await deleteFolder(core, requireAuth(request).userId, id);
      return reply.code(204).send();
    },
  );

  // ---- Tags ----

  app.get(
    '/api/tags',
    { config: user, schema: { response: { 200: z.object({ tags: z.array(tagSchema) }) } } },
    async (request) => ({ tags: await listTags(core.db, requireAuth(request).userId) }),
  );

  app.post(
    '/api/tags',
    { config: user, schema: { body: tagNameSchema, response: { 201: tagSchema } } },
    async (request, reply) => {
      const { name } = request.body as z.infer<typeof tagNameSchema>;
      const tag = await createTag(core, requireAuth(request).userId, name);
      return reply.code(201).send({ ...tag, entryCount: 0 });
    },
  );

  app.patch(
    '/api/tags/:id',
    {
      config: user,
      schema: { params: idParams, body: tagNameSchema, response: { 200: tagSchema } },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { id } = request.params as z.infer<typeof idParams>;
      const { name } = request.body as z.infer<typeof tagNameSchema>;
      await renameTag(core, userId, id, name);
      const tag = (await listTags(core.db, userId)).find((t) => t.id === id);
      return tag ?? { id, name, entryCount: 0 };
    },
  );

  app.delete(
    '/api/tags/:id',
    { config: user, schema: { params: idParams } },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      await deleteTag(core, requireAuth(request).userId, id);
      return reply.code(204).send();
    },
  );

  app.put(
    '/api/entries/:id/tags',
    {
      config: user,
      schema: {
        params: entryParams,
        body: entryTagsSchema,
        response: { 200: z.object({ added: z.number(), removed: z.number() }) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof entryParams>;
      const { tagIds } = request.body as z.infer<typeof entryTagsSchema>;
      return setEntryTags(core, requireAuth(request).userId, id, tagIds);
    },
  );
}
