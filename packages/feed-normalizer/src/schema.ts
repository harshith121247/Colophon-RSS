import { z } from 'zod';

/** Caps that keep one hostile or bloated feed from exhausting memory or the database. */
export const LIMITS = {
  maxEntries: 500,
  maxTitleChars: 1_000,
  maxHtmlChars: 1_000_000,
  maxUrlChars: 2_048,
  maxEnclosures: 20,
} as const;

export const FEED_FORMATS = ['rss', 'rdf', 'atom', 'json'] as const;
export type FeedFormat = (typeof FEED_FORMATS)[number];

const url = z.string().max(LIMITS.maxUrlChars);

export const enclosureSchema = z.object({
  url,
  mimeType: z.string().max(200).nullable(),
  lengthBytes: z.number().int().min(0).nullable(),
  durationSeconds: z.number().int().min(0).nullable(),
});

export const normalizedEntrySchema = z.object({
  /** Stable per-feed identity (see `entryIdentity`). */
  identityKey: z.string().min(3),
  guid: z.string().max(LIMITS.maxUrlChars).nullable(),
  url: url.nullable(),
  /** `url` with tracking parameters and fragment removed. */
  canonicalUrl: url.nullable(),
  title: z.string().max(LIMITS.maxTitleChars).nullable(),
  author: z.string().max(LIMITS.maxTitleChars).nullable(),
  /** ISO timestamps. */
  publishedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  /** True when the date was missing, unparseable, or clamped from the future. */
  publishedAtEstimated: z.boolean(),
  /** Unsanitized HTML exactly as the feed sent it (sanitized in Phase 5). */
  summaryHtml: z.string().max(LIMITS.maxHtmlChars).nullable(),
  contentHtml: z.string().max(LIMITS.maxHtmlChars).nullable(),
  enclosures: z.array(enclosureSchema).max(LIMITS.maxEnclosures),
});

export const normalizedFeedSchema = z.object({
  format: z.enum(FEED_FORMATS),
  title: z.string().max(LIMITS.maxTitleChars).nullable(),
  siteUrl: url.nullable(),
  description: z.string().max(10_000).nullable(),
  lang: z.string().max(35).nullable(),
  iconUrl: url.nullable(),
  /** The feed's own "check me every N seconds" hint (`<ttl>`, `sy:updatePeriod`). */
  updatePeriodSeconds: z.number().int().min(0).nullable(),
  entries: z.array(normalizedEntrySchema).max(LIMITS.maxEntries),
});

export type Enclosure = z.infer<typeof enclosureSchema>;
export type NormalizedEntry = z.infer<typeof normalizedEntrySchema>;
export type NormalizedFeed = z.infer<typeof normalizedFeedSchema>;

/** Never thrown: parse failures are returned as values (CLAUDE.md §6). */
export interface FeedParseError {
  code: 'parse';
  reason: 'empty' | 'not_a_feed' | 'invalid_json' | 'invalid_output' | 'too_deep';
  message: string;
}

export type ParseResult = { ok: true; feed: NormalizedFeed } | { ok: false; error: FeedParseError };
