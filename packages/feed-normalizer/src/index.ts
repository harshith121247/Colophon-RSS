/**
 * @colophon/feed-normalizer — turns RSS 0.9x/1.0/2.0, Atom 0.3/1.0, and JSON Feed 1.x into
 * one canonical, validated shape. Pure: no I/O, no database. Never resolves DTDs or
 * external entities; never throws on bad input.
 */
export { parseFeed, type ParseOptions } from './parse';
export {
  FEED_FORMATS,
  LIMITS,
  normalizedEntrySchema,
  normalizedFeedSchema,
  type Enclosure,
  type FeedFormat,
  type FeedParseError,
  type NormalizedEntry,
  type NormalizedFeed,
  type ParseResult,
} from './schema';
export { entryIdentity } from './build';
export { parseFeedDate } from './dates';
export { canonicalUrl, resolveUrl } from './urls';
export { decodeFeedBytes, type DecodedText } from './encoding';
export { DEFAULT_ICON_PATH, discoverIcons } from './icons';
export { COMMON_FEED_PATHS, discoverFeeds, type DiscoveredFeed } from './discovery';
export {
  parseOpml,
  writeOpml,
  type OpmlExport,
  type OpmlExportFeed,
  type OpmlExportFolder,
  type OpmlFeed,
  type OpmlParseResult,
} from './opml';
export {
  createFeedResolver,
  normalizeFeedInput,
  type FeedFetcher,
  type FeedResolver,
  type FoundFeed,
  type Resolution,
} from './resolve';
