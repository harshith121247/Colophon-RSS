/**
 * Request and response shapes for the reader API (Phase 6), shared by the API and the web
 * app. Responses are parsed through these on the way out, so nothing outside them is sent.
 */
import { z } from 'zod';

const uuid = z.uuid();
/** Entry ids are bigints in the database; they fit JavaScript numbers for centuries. */
const entryId = z.coerce.number().int().positive();

/** `all`, `starred`, `saved`, `due` (saved and back again), `subscription:<uuid>`, `folder:<uuid>`, `tag:<uuid>`. */
export const viewKeySchema = z
  .string()
  .max(60)
  .regex(
    /^(?:all|starred|saved|due|(?:subscription|folder|tag|smart):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/,
    'Unknown view.',
  );

// ---- Library: subscriptions, folders, tags ----

export const subscriptionSchema = z.object({
  id: uuid,
  feedId: z.number(),
  folderId: uuid.nullable(),
  title: z.string(),
  customTitle: z.string().nullable(),
  feedTitle: z.string().nullable(),
  feedUrl: z.string(),
  siteUrl: z.string().nullable(),
  /** The website's icon, through our signed image proxy; null shows its first letter. */
  icon: z.string().nullable(),
  health: z.enum(['active', 'degraded', 'dead']),
  lastErrorClass: z.string().nullable(),
  lastSuccessAt: z.date().nullable(),
  createdAt: z.date(),
});
export type SubscriptionDto = z.infer<typeof subscriptionSchema>;

export const discoverRequestSchema = z.object({
  url: z.string().trim().min(1).max(2048),
});

export const discoveredFeedSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
});

/** What an address turned out to be: one feed, or several for the reader to pick from. */
export const discoverResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('feed'), feed: discoveredFeedSchema }),
  z.object({ kind: z.literal('choices'), feeds: z.array(discoveredFeedSchema).min(2) }),
]);
export type DiscoverResponse = z.infer<typeof discoverResponseSchema>;

export const subscribeRequestSchema = discoverRequestSchema.extend({
  folderId: uuid.nullable().optional(),
  title: z.string().trim().max(200).nullable().optional(),
});

export const subscribeResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('subscribed'), subscription: subscriptionSchema }),
  z.object({ kind: z.literal('choices'), feeds: z.array(discoveredFeedSchema).min(2) }),
]);

export const updateSubscriptionSchema = z
  .object({
    /** A new name, or null to go back to the feed's own. */
    title: z.string().trim().max(200).nullable().optional(),
    folderId: uuid.nullable().optional(),
  })
  .refine((v) => v.title !== undefined || v.folderId !== undefined, 'Nothing to change.');

export const folderSchema = z.object({
  id: uuid,
  parentId: uuid.nullable(),
  name: z.string(),
  position: z.number(),
  createdAt: z.date(),
});

export const createFolderSchema = z.object({
  name: z.string().max(100),
  parentId: uuid.nullable().optional(),
});
export const renameSchema = z.object({ name: z.string().max(100) });

export const tagSchema = z.object({
  id: uuid,
  name: z.string(),
  entryCount: z.number(),
});
export const tagNameSchema = z.object({ name: z.string().max(60) });
export const entryTagsSchema = z.object({ tagIds: z.array(uuid).max(20) });

// ---- Reading: entries, state, counts, undo, markers ----

const searchText = z.string().max(1000);

export const listEntriesQuerySchema = z.object({
  view: viewKeySchema.default('all'),
  state: z.enum(['all', 'unread', 'read']).default('all'),
  /** A search in the search language (GRAMMAR.md), narrowing the view. */
  q: searchText.optional(),
  /** Overrides the order the search or smart folder asks for (newest by default). */
  order: z.enum(['newest', 'oldest', 'relevant']).optional(),
  /** Entry id of the last item shown; for `relevant` order, the number of items shown. */
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const entryListItemSchema = z.object({
  id: z.number(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  author: z.string().nullable(),
  publishedAt: z.date().nullable(),
  ingestedAt: z.date(),
  wordCount: z.number().nullable(),
  excerpt: z.string(),
  /** The article's first picture (a signed image-proxy address), for the list. */
  image: z.string().nullable(),
  feed: z.object({
    id: z.number(),
    subscriptionId: uuid.nullable(),
    title: z.string().nullable(),
    /** Only where the reader may not follow it (Explore); else it is in their library. */
    icon: z.string().nullable().optional(),
    siteUrl: z.string().nullable(),
  }),
  read: z.boolean(),
  starred: z.boolean(),
  saved: z.boolean(),
  /** A saved article: when it comes back for another look, and how often it has. */
  backAt: z.date().nullable(),
  timesBack: z.number(),
});

export const entryPageSchema = z.object({
  items: z.array(entryListItemSchema),
  nextCursor: z.number().nullable(),
  /** The order used. */
  order: z.enum(['newest', 'oldest', 'relevant']),
  /** Nothing matched exactly; these are titles resembling the search's words. */
  fuzzy: z.boolean(),
});

export const entryDetailSchema = entryListItemSchema.extend({
  /** Already sanitized at ingest (ADR 0010): safe to render. */
  contentHtml: z.string().nullable(),
  extractedHtml: z.string().nullable(),
  extractionStatus: z.string().nullable(),
  lang: z.string().nullable(),
  /** Its website's id in the catalog, when the reader could follow it from here. */
  catalogSite: z.string().nullable(),
  /** What cleaning took out of the article, for "What we removed". */
  removalReport: z
    .object({
      elementsRemoved: z.number(),
      trackersRemoved: z.number(),
      linksDecloaked: z.number(),
      paramsStripped: z.number(),
      embedsBlocked: z.number(),
    })
    .nullable(),
  tags: z.array(z.object({ id: uuid, name: z.string() })),
});

export const entryStateRequestSchema = z.object({
  ids: z.array(entryId).min(1).max(500),
  action: z.enum(['open', 'read', 'unread', 'star', 'unstar', 'save', 'unsave', 'keep']),
});

export const exploreQuerySchema = z.object({ topic: z.string().max(60).optional() });
export const exploreResponseSchema = z.object({ items: z.array(entryListItemSchema) });

export const markReadRequestSchema = z.object({
  view: viewKeySchema,
  /** Mark only what this search shows within the view. */
  q: searchText.optional(),
  /** The newest entry the reader had loaded; anything newer stays unread. */
  upTo: entryId,
});

export const changedSchema = z.object({ changed: z.number() });

export const countsSchema = z.object({
  subscriptions: z.record(z.string(), z.number()),
  folders: z.record(z.string(), z.number()),
  /** Per smart folder, stopping at 1000 (show "999+"). */
  smart: z.record(z.string(), z.number()),
  total: z.number(),
  starred: z.number(),
  saved: z.number(),
  /** Saved articles that are back for another look. */
  due: z.number(),
});

export const undoPreviewSchema = z.object({
  /** Plain words for what undo would reverse, e.g. "Mark 300 articles as read". */
  label: z.string(),
  occurredAt: z.date(),
});
export const undoStateSchema = z.object({ next: undoPreviewSchema.nullable() });
export const undoResultSchema = z.object({
  undone: undoPreviewSchema.nullable(),
  next: undoPreviewSchema.nullable(),
});

export const markersSchema = z.object({ markers: z.record(z.string(), z.number()) });
export const setMarkerSchema = z.object({ entryId });

// ---- Tidying up ----

export const readingByFeedSchema = z.object({
  /** When the numbers were last counted (once a night); null before the first time. */
  countedAt: z.date().nullable(),
  feeds: z.array(
    z.object({
      subscriptionId: uuid,
      /** Articles in the last 90 days, or since following it. */
      received: z.number(),
      opened: z.number(),
      starred: z.number(),
      lastOpenedAt: z.date().nullable(),
      /** Why it is suggested for tidying: it stopped working, or is never or rarely opened. */
      reason: z.enum(['stopped', 'never', 'rarely']).nullable(),
    }),
  ),
});
export type ReadingByFeed = z.infer<typeof readingByFeedSchema>;

export const keepFeedRequestSchema = z.strictObject({
  id: uuid,
  /** Also moves it to this folder; null for none. */
  folderId: uuid.nullable().optional(),
});

// ---- OPML import ----

export const importReportLineSchema = z.object({
  title: z.string().nullable(),
  url: z.string().nullable(),
  outcome: z.enum(['skipped', 'failed']),
  reason: z.string(),
});

export const importStatusSchema = z.object({
  id: uuid,
  status: z.enum(['pending', 'running', 'done', 'failed']),
  total: z.number(),
  processed: z.number(),
  added: z.number(),
  skipped: z.number(),
  failed: z.number(),
  /** Lines that were skipped or failed, with the reason in plain words. */
  report: z.array(importReportLineSchema),
  createdAt: z.date(),
  finishedAt: z.date().nullable(),
});

// ---- Search and smart folders ----

export const queryCheckRequestSchema = z.object({ q: searchText });

/** Whether a search reads, and if not, what and where the problem is (for live checking). */
export const queryCheckResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), normalized: z.string() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ message: z.string(), start: z.number(), end: z.number() }),
  }),
]);

export const smartFolderSchema = z.object({
  id: uuid,
  name: z.string(),
  /** The saved search, in standard form. */
  query: z.string(),
  position: z.number(),
  createdAt: z.date(),
});

export const createSmartFolderSchema = z.object({
  name: z.string().max(100),
  query: searchText,
});

export const updateSmartFolderSchema = z
  .object({ name: z.string().max(100).optional(), query: searchText.optional() })
  .refine((v) => v.name !== undefined || v.query !== undefined, 'Nothing to change.');

export type EntryListItem = z.infer<typeof entryListItemSchema>;
export type EntryPage = z.infer<typeof entryPageSchema>;
export type EntryDetail = z.infer<typeof entryDetailSchema>;
export type EntryAction = z.infer<typeof entryStateRequestSchema>['action'];
export type Counts = z.infer<typeof countsSchema>;
export type FolderDto = z.infer<typeof folderSchema>;
export type TagDto = z.infer<typeof tagSchema>;
export type SmartFolderDto = z.infer<typeof smartFolderSchema>;
export type ImportStatus = z.infer<typeof importStatusSchema>;
export type UndoResult = z.infer<typeof undoResultSchema>;
export type QueryCheck = z.infer<typeof queryCheckResponseSchema>;
export type SubscribeResponse = z.infer<typeof subscribeResponseSchema>;
