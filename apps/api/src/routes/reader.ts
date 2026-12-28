/**
 * Reading: article lists and pages, read/star/save, mark-all-read, unread counts, undo, and
 * "since you last looked" markers. Lists go through core's single list function, which
 * compiles each view through query-lang (CLAUDE.md §5, hooks 4 and 5).
 */
import {
  exploreEntries,
  getEntry,
  keepFeed,
  keepSaved,
  openEntries,
  readingByFeed,
  getMarkers,
  getAllUnreadCounts,
  resolveView,
  searchEntries,
  markRead,
  markUnread,
  markViewRead,
  peekUndo,
  setMarker,
  setSaved,
  setStarred,
  undoLast,
  type CoreContext,
  type EntryListItem,
  type UndoPreview,
} from '@colophon/core';
import {
  changedSchema,
  countsSchema,
  entryDetailSchema,
  exploreQuerySchema,
  exploreResponseSchema,
  entryPageSchema,
  entryStateRequestSchema,
  keepFeedRequestSchema,
  listEntriesQuerySchema,
  readingByFeedSchema,
  markersSchema,
  markReadRequestSchema,
  setMarkerSchema,
  undoResultSchema,
  undoStateSchema,
  viewKeySchema,
} from '@colophon/contracts';
import { parseSearch, q as queries } from '@colophon/query-lang';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../http';
import { openOffers, type Offer } from '../offers';
import { pictureSigner } from '../images/picture';

/** Articles on the Explore page, which has no second page. */
const EXPLORE_LIMIT = 150;

const user = { auth: 'user' } as const;
const entryParams = z.object({ id: z.coerce.number().int().positive() });
const viewParams = z.object({ view: viewKeySchema });

/** Only what the reader needs; the group id stays internal. */
const preview = (p: UndoPreview | null) =>
  p ? { label: p.label, occurredAt: p.occurredAt } : null;

interface ReaderDeps {
  core: CoreContext;
  /** Turns an outside picture's address into one of ours (createImageSigner). */
  signImage: (url: string) => string | null;
}

export function registerReaderRoutes(app: FastifyInstance, deps: ReaderDeps) {
  const { core } = deps;
  const picture = pictureSigner(deps.signImage);
  /** The website as the catalog names it, with its icon: it isn't in the reader's library. */
  const offeredFeed = ({ feed }: EntryListItem, offer: Offer) => ({
    ...feed,
    title: offer.site.title,
    icon: offer.feed.iconUrl === null ? null : deps.signImage(offer.feed.iconUrl),
  });

  app.get(
    '/api/entries',
    {
      config: user,
      schema: { querystring: listEntriesQuerySchema, response: { 200: entryPageSchema } },
    },
    async (request) => {
      const input = request.query as z.infer<typeof listEntriesQuerySchema>;
      const page = await searchEntries(core, requireAuth(request).userId, {
        view: input.view,
        state: input.state,
        limit: input.limit,
        ...(input.q === undefined ? {} : { text: input.q }),
        ...(input.order === undefined ? {} : { order: input.order }),
        ...(input.after === undefined ? {} : { after: input.after }),
      });
      return { ...page, items: page.items.map((i) => ({ ...i, image: picture(i) })) };
    },
  );

  app.get(
    '/api/explore',
    {
      config: user,
      schema: { querystring: exploreQuerySchema, response: { 200: exploreResponseSchema } },
    },
    async (request) => {
      const { userId } = requireAuth(request);
      const { topic } = request.query as z.infer<typeof exploreQuerySchema>;
      const offers = await openOffers(core);
      const feedIds = [...offers]
        .filter(([, o]) => !o.feed.broken && (topic === undefined || o.topic.id === topic))
        .map(([feedId]) => feedId);
      const items = await exploreEntries(core, userId, { feedIds, limit: EXPLORE_LIMIT });
      return {
        items: items.map((item) => {
          const offer = offers.get(item.feed.id);
          return {
            ...item,
            image: picture(item),
            ...(offer ? { feed: offeredFeed(item, offer) } : {}),
          };
        }),
      };
    },
  );

  app.get(
    '/api/entries/:id',
    { config: user, schema: { params: entryParams, response: { 200: entryDetailSchema } } },
    async (request) => {
      const { id } = request.params as z.infer<typeof entryParams>;
      const offers = await openOffers(core);
      const entry = await getEntry(core.db, requireAuth(request).userId, id, [...offers.keys()]);
      const offer = entry.feed.subscriptionId === null ? offers.get(entry.feed.id) : undefined;
      return {
        ...entry,
        image: picture(entry),
        ...(offer ? { feed: offeredFeed(entry, offer) } : {}),
        catalogSite: offer?.site.id ?? null,
      };
    },
  );

  app.post(
    '/api/entries/state',
    { config: user, schema: { body: entryStateRequestSchema, response: { 200: changedSchema } } },
    async (request) => {
      const { userId } = requireAuth(request);
      const { ids, action } = request.body as z.infer<typeof entryStateRequestSchema>;
      const open = [...(await openOffers(core)).keys()];
      const result = await (() => {
        switch (action) {
          case 'open':
            return openEntries(core, userId, ids, open);
          case 'keep':
            return keepSaved(core, userId, ids);
          case 'read':
            return markRead(core, userId, ids, open);
          case 'unread':
            return markUnread(core, userId, ids, open);
          case 'star':
          case 'unstar':
            return setStarred(core, userId, ids, action === 'star', open);
          case 'save':
          case 'unsave':
            return setSaved(core, userId, ids, action === 'save', open);
        }
      })();
      return { changed: result.changed };
    },
  );

  app.post(
    '/api/mark-read',
    { config: user, schema: { body: markReadRequestSchema, response: { 200: changedSchema } } },
    async (request) => {
      const { userId } = requireAuth(request);
      const { view, upTo, q } = request.body as z.infer<typeof markReadRequestSchema>;
      const scope = (await resolveView(core.db, userId, view)).query;
      const search = q?.trim() ? parseSearch(q).query : queries.all();
      const query =
        search.kind === 'all' ? scope : scope.kind === 'all' ? search : queries.and(scope, search);
      const result = await markViewRead(core, userId, query, upTo);
      return { changed: result.changed };
    },
  );

  app.get(
    '/api/counts',
    { config: user, schema: { response: { 200: countsSchema } } },
    async (request) => getAllUnreadCounts(core, requireAuth(request).userId),
  );

  app.get(
    '/api/tidy',
    { config: user, schema: { response: { 200: readingByFeedSchema } } },
    async (request) => readingByFeed(core, requireAuth(request).userId),
  );

  app.post(
    '/api/tidy/keep',
    { config: user, schema: { body: keepFeedRequestSchema, response: { 200: changedSchema } } },
    async (request) => {
      const { id, folderId } = request.body as z.infer<typeof keepFeedRequestSchema>;
      await keepFeed(core, requireAuth(request).userId, id, folderId);
      return { changed: 1 };
    },
  );

  app.get(
    '/api/undo',
    { config: user, schema: { response: { 200: undoStateSchema } } },
    async (request) => ({ next: preview(await peekUndo(core, requireAuth(request).userId)) }),
  );

  app.post(
    '/api/undo',
    { config: user, schema: { response: { 200: undoResultSchema } } },
    async (request) => {
      const { userId } = requireAuth(request);
      const undone = await undoLast(core, userId);
      return { undone: preview(undone), next: preview(await peekUndo(core, userId)) };
    },
  );

  app.get(
    '/api/markers',
    { config: user, schema: { response: { 200: markersSchema } } },
    async (request) => ({ markers: await getMarkers(core.db, requireAuth(request).userId) }),
  );

  app.put(
    '/api/markers/:view',
    {
      config: user,
      schema: {
        params: viewParams,
        body: setMarkerSchema,
        response: { 200: z.object({ entryId: z.number() }) },
      },
    },
    async (request) => {
      const { view } = request.params as z.infer<typeof viewParams>;
      const { entryId } = request.body as z.infer<typeof setMarkerSchema>;
      return { entryId: await setMarker(core, requireAuth(request).userId, view, entryId) };
    },
  );
}
