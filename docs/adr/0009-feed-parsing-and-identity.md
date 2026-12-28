# 0009 — Feed parsing, entry identity, revisions, and the re-GUID guard

- **Status:** accepted
- **Date:** 2026-12-21
- **Phase:** 4

## Context

Real feeds are messy: wrong encodings, broken markup, invented date formats, missing or
reused IDs, relative links, and blogs that move platforms and re-issue every post ID at
once. Feeds also come from strangers, so parsing must be safe against hostile XML. Every
later feature (unread counts, undo, search, resurfacing) depends on one article staying one
entry for its whole life.

## Decision

**Parsing safety**

- XML is read with htmlparser2 in XML mode with entity decoding off. It never processes a
  DTD, so entity expansion ("billion laughs") and external entities (XXE) cannot happen.
  Entities are decoded once, afterwards, with a fixed HTML table. CDATA is kept as-is.
- A linear pre-scan refuses documents whose elements nest more than 1,000 deep
  (`too_deep`) before the XML library runs: htmlparser2 shifts its open-tag array at the
  front, so its cost is tags × depth (50,000 levels took ~9 s on CI). Real feeds stay under
  ~20 levels; at this limit a hostile 5 MB body parses in under a second.
- Hard limits: reading depth 64, 500 entries, title 1,000 characters, HTML 1 MB per field,
  URL 2,048 characters, 20 enclosures. Only `http(s)` URLs survive.
- `parseFeed` never throws. It returns `{ ok: true, feed }` or a `parse` error with a reason
  (`empty`, `not_a_feed`, `invalid_json`, `invalid_output`, `too_deep`), and its output is validated
  against a Zod schema before it leaves the package.
- Encoding: byte-order mark or XML Appendix F signature → HTTP charset → XML declaration →
  UTF-8. A UTF-16/32 label on bytes that are plainly ASCII-compatible is ignored.
- Dates are parsed leniently (RFC 822 variants, ISO 8601 variants, US-style, Unix
  timestamps). A date more than 10 minutes in the future is replaced by the fetch time and
  marked `published_at_estimated`; a later real date replaces an estimate, never the reverse.
- Relative links and images in article HTML are made absolute against `xml:base`, then the
  entry link, then the feed URL.

**Raw versus clean**

- The raw download stays in object storage (30 days, ADR 0002). The parser's output goes to
  `entries.source_summary_html` / `source_content_html`: absolute but **not yet sanitized**.
  The sanitized copy (`content_html`) is produced in Phase 5 and is the only HTML a client
  ever receives. Any source change resets `sanitizer_version` to 0 so Phase 5 redoes it.

**Identity**

- `identity_key` is `g:` + GUID/id, else `u:` + canonical URL (tracking parameters and
  fragment removed), else `h:` + hash of title and date. It is unique per feed.
- A content hash (title, link, summary, content, enclosure URLs) separates "updated" from
  "unchanged". On change, the previous version goes to `entry_revisions`; the newest 20
  revisions per entry are kept.
- A download processed after a newer one (retries, queue reordering) is detected by
  `fetchedAt < updated_at` and skipped, so older content never overwrites newer.
- Ingest takes a per-feed advisory lock and inserts oldest first, so entry ids follow
  publication order within a document.

**Re-GUID guard**

- When a feed that already has entries sends 10 or more items and more than half look new,
  the new-looking items are first matched against existing entries by canonical URL, then
  by title within a day of the date. Matches update the existing entry, which also
  **adopts the new ID**; only the rest are inserted.
- Adopting the new ID matters: the feed farm showed that otherwise a later fetch, with only
  a few unknown items, stays under the threshold and duplicates the remainder.

**Pipeline**

- The fetch worker stores the raw body and writes a `feed.fetched` outbox row in the same
  transaction as the fetch result. Each scheduler tick relays those rows to the `process`
  queue with job id `outbox-{id}`, so one row can never become two jobs. The process job
  loads the body, parses, and ingests; it is idempotent, and a body already removed by
  retention is logged and skipped. An unreadable feed gets error class `parse`.
- Ingest writes an `entries.ingested` outbox row for Phase 5 and refreshes feed metadata,
  the `<ttl>` / `sy:updatePeriod` hint (a lower bound on the poll interval), and the
  posting-gap estimate (median gap between entry dates, blended into the scheduler's EWMA).

## Consequences

- The corpus (`fixtures/feeds`, 316 feeds: 289 from feedparser, 12 from gofeed, 15
  handmade platform quirks) is checked in with golden output; any parser change shows up as
  a reviewable diff. Every bug from a real feed adds a fixture first.
- No DTD support means feeds relying on custom entity declarations lose those entities
  (they appear as text). This is deliberate; standard HTML entities still work.
- Title matching in the re-GUID guard could merge two different posts with the same title
  on the same day in a mass re-ID; the URL match runs first, which makes this rare, and it
  never happens outside a suspected re-GUID.
- The farm runs real RSS, Atom, JSON Feed, and ID-less RSS through the whole pipeline and
  fails if any feed holds more or fewer entries than the posts it served.
