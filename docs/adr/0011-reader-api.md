# 0011 — Reader API: lists, undo, OPML import, live updates

- **Status:** accepted
- **Date:** 2026-12-22
- **Phase:** 6

## Context

Phase 6 turns the stored feeds into a reader: following feeds, folders and tags,
read/star/save, mark-all-read, global undo, OPML import and export, and live updates, all
behind an API that a client can use without the web app. It has to stay correct with
sparse read state (a watermark per subscription plus exceptions), stay private between
readers, and leave room for Editions (Phase 9) and the query language (Phase 7).

## Decision

**One list path (hooks 4 and 5)**

- Every list (`GET /api/entries`, counts, mark-read for a view) goes through
  `listEntries` in `@colophon/core`. It compiles a typed filter tree from
  `@colophon/query-lang` into parameterized SQL with fixed aliases (`e` entries, `s` the
  reader's subscription, `u` their per-entry state). It also passes through
  `deliveryGate()`, which is empty until Editions.
- The AST and compiler were pulled forward from Phase 7 (approved), so search and smart
  folders reuse the same path; Phase 7 adds the text syntax on top.
- Lists name a **view**: `all`, `starred`, `saved`, `subscription:<id>`, `folder:<id>`,
  `tag:<id>` (and later `smart:<id>`). View keys are defined once in query-lang and shared
  by lists, mark-read, and "where I left off" markers.
- A reader sees cleaned entries (`sanitizer_version > 0`) of feeds they follow, plus
  anything they starred or saved even after unfollowing. Read state of entries outside a
  subscription comes only from their own exceptions.
- Paging is by entry id cursor, newest or oldest first, at most 200 per page.

**Read state and bulk actions**

- Mark-all-read for a whole subscription, folder or `all` moves watermarks to the newest
  entry the reader had loaded (`upTo`) and clears older exceptions. For other views
  (tags, starred), matching unread entries get individual exceptions, capped at 5,000 per
  call.
- A new subscription starts with the feed's 10 newest entries unread. A feed with no
  entries yet applies the same rule on its first ingest, so imports start the same way.

**Undo**

- Every user-state change records events in its transaction (hook 1). Undo finds the
  reader's most recent event group from the last 24 hours, up to 50 steps back, that has
  not been undone. It applies the inverse of each event, newest first, and records those
  as compensating events (`source = 'undo'`, `undoes_group_id`). History is never deleted.
- Inverses are best effort where the world moved on (an entry deleted by retention, a
  feed already unfollowed). A name clash (folder or tag renamed back onto a name now
  taken) is refused with a plain message instead of half-undoing.
- System work (duplicate-feed merges) records `source = 'system'` events, which are not
  offered for undo.
- An OPML import records all its events in one group, the import job's id (via
  `CoreContext.eventGroupId`), so one undo removes the whole import ("Follow 40 feeds").
  Undo is refused while that import is still running, so the import never writes into a
  group that was already undone.
- A property test applies random sequences of every kind of action and checks that undoing
  all of them restores subscriptions, folders, tags, entry tags and per-entry state
  exactly.

**Following feeds**

- Discovery (`createFeedResolver`, in `@colophon/feed-normalizer`) takes a pasted address,
  site, or bare domain. It accepts a feed as is; follows the single feed a page
  advertises; offers a choice when there are several; otherwise tries common paths one at
  a time. The package stays free of I/O: the caller passes in `@colophon/fetcher`, so every
  request has the SSRF guard and size and time limits. Failures are plain-words results,
  which the API turns into `invalid` errors.
- Each lookup fetches someone else's site, so it has its own per-reader hourly limit
  (`LIMIT_DISCOVER_PER_USER_PER_HOUR`, default 60).
- A new feed is due for fetching at once, so the scheduler picks it up within seconds.
  The API does not ingest it inline; that would duplicate the fetch pipeline.
- Duplicate feeds (one's canonical URL is another's address) are merged nightly
  (`merge-duplicate-feeds`, 03:41 UTC). Readers move to the oldest feed, keeping their read
  position. `merged_into_feed_id` stops the duplicate from being fetched and sends future
  subscribes to the survivor.

**OPML**

- Upload is the raw file (`POST /api/opml/import`), capped by `QUOTA_MAX_OPML_BYTES` and
  `QUOTA_MAX_OPML_ENTRIES`. The file is parsed at once with the same safe XML reader as
  feeds (no DTDs, no entity expansion), so a broken file is refused with a reason.
- Reading is forgiving of real exports: Feedly, Inoreader, NetNewsWire, podcast apps,
  lower-case attributes, folders given as `category`, sites listed without a feed. Folders
  deeper than Colophon's one level are flattened into their second level.
- The job is recorded with an outbox row and run by the `import` worker. It follows feeds
  one by one, saving progress after each, so a retry resumes where it stopped. It reuses
  existing folders (ignoring case) and reports every skipped or failed line in plain
  words (at most 1,000 listed; the counts stay exact). A site-only line takes the first
  feed the site offers. One import per reader runs at a time.
- Export writes OPML 2.0 with folders, subfolders, names and site addresses; it
  round-trips through Colophon and the common readers. **Tags do not go into OPML:** in
  Colophon they belong to articles, while OPML lists feeds. This narrows the roadmap's
  "folders + tags round-trip" to folders; a full data export (including tags) is planned
  with account export.

**Live updates**

- `GET /api/events/stream` is server-sent events, one stream per open tab. Workers and the
  API publish small notices on one Redis channel (`colophon:live`); each API process holds
  one subscription and relays only what concerns its connected readers:
  - `entries` (feeds that gained readable entries; announced by the content worker when
    entries first become visible, not on reprocessing),
  - `state` (the reader changed something; published after any successful mutating
    request, so other tabs and devices refresh),
  - `import` (progress).
- Notices say _that_ something changed, never content. Clients refetch through the normal
  authorized routes, so the channel cannot leak another reader's data.
- A missed notice only delays a refresh, so publishing failures are logged and never fail
  a job or request.
- Streams send a heartbeat comment every 25 seconds. A reader may hold
  `LIVE_MAX_CONNECTIONS_PER_USER` streams (default 5); a new one beyond that closes the
  oldest.

**API conventions added**

- All reader routes are `auth: 'user'` with Zod schemas from `@colophon/contracts`
  (`reader.ts`), and responses are parsed through them on the way out. Another reader's
  ids are `not_found`.
- The session check and general rate limit now run in `preValidation`, before input
  validation. Signed-out callers always get 401 and learn nothing about a route's input,
  and invalid requests count against the limit.
- Oversized uploads are `413 too_large`.

## Consequences

- An API-only client can do everything the web app will (the walkthrough test and the CI
  stack step prove it), and Phase 8 builds the UI on these shapes.
- The `entries` fan-out scans connected readers per notice. That is fine at v1's hundreds
  of readers. If one API process ever holds tens of thousands of streams, an index from
  feed to readers replaces the scan, without changing the protocol.
- Undo of an import removes feeds and folders it created, but not folders that already
  existed. Undo cannot run until the import finishes.
- Tags are not portable through OPML (see above).
