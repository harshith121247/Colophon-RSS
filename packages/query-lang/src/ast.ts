/**
 * The query tree every article list compiles from (hook 5). Phase 6 builds it from typed
 * filters (this feed, this folder, unread…); Phase 7 adds the text language (`folder:tech
 * is:unread "rust"`), free-text search, and more fields, all producing this same tree.
 */
export type EntryState = 'unread' | 'read' | 'starred' | 'saved' | 'due';

/** A span of time back from now: `7d`, `12h`, `2w`, `3m` (months), `1y`. */
export interface RelativeTime {
  amount: number;
  unit: 'h' | 'd' | 'w' | 'm' | 'y';
}

/** `2026-12-01` (a UTC day) or a span back from now. */
export type DateValue = { day: string } | { ago: RelativeTime };

export type Query =
  | { kind: 'all' }
  | { kind: 'and'; queries: Query[] }
  | { kind: 'or'; queries: Query[] }
  | { kind: 'not'; query: Query }
  /** Entries of one of the user's subscriptions. */
  | { kind: 'subscription'; subscriptionId: string }
  /** Entries of subscriptions in a folder or its child folders. */
  | { kind: 'folder'; folderId: string }
  /** Entries the user tagged with a tag. */
  | { kind: 'tag'; tagId: string }
  | { kind: 'state'; state: EntryState }
  // ---- From the text language (Phase 7) ----
  /** Words or an exact phrase anywhere in the entry (full-text search). */
  | { kind: 'text'; value: string; phrase: boolean }
  /** Entries of the feed the reader calls this (its own name or the feed's), any case. */
  | { kind: 'feedName'; name: string }
  /** Entries in the folder with this name, or its subfolders. */
  | { kind: 'folderName'; name: string }
  /** Entries carrying the tag with this name. */
  | { kind: 'tagName'; name: string }
  /** Author contains this text. */
  | { kind: 'author'; value: string }
  /** Title contains this text. */
  | { kind: 'title'; value: string }
  /** Language, e.g. `en` (also matches `en-GB`). */
  | { kind: 'lang'; value: string }
  /** Article address is on this site or one of its subdomains. */
  | { kind: 'domain'; value: string }
  /** Published (or, if undated, received) on or after / before a date. */
  | { kind: 'date'; field: 'after' | 'before'; value: DateValue }
  | { kind: 'has'; what: 'image' | 'enclosure' };

/** Result order a search can ask for (`sort:` in the text language). */
export type SortOrder = 'newest' | 'oldest' | 'relevant';

/** A parsed search: the filter, plus the order it asked for, if any. */
export interface Search {
  query: Query;
  sort: SortOrder | null;
}

/** Shorthands for building queries in code. */
export const q = {
  all: (): Query => ({ kind: 'all' }),
  and: (...queries: Query[]): Query => ({ kind: 'and', queries }),
  or: (...queries: Query[]): Query => ({ kind: 'or', queries }),
  not: (query: Query): Query => ({ kind: 'not', query }),
  subscription: (subscriptionId: string): Query => ({ kind: 'subscription', subscriptionId }),
  folder: (folderId: string): Query => ({ kind: 'folder', folderId }),
  tag: (tagId: string): Query => ({ kind: 'tag', tagId }),
  state: (state: EntryState): Query => ({ kind: 'state', state }),
  text: (value: string, phrase = false): Query => ({ kind: 'text', value, phrase }),
};
