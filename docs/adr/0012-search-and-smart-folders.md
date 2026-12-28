# 0012 — Search language, search index, smart folders, and keeping them fast

- **Status:** accepted
- **Date:** 2026-12-22
- **Phase:** 7

## Context

Phase 7 adds a search bar that understands filters (`"type safety" folder:Tech after:7d
-is:read`), saved searches shown as smart folders with unread counts, and `q=` on the list
API. The owner approved speed targets on a 5,000,000-article library (25,000 feeds, 500
readers with 150 feeds each), as the time 95% of requests finish within:

|                                      | target |
| ------------------------------------ | ------ |
| searches                             | 300 ms |
| lists and smart folders              | 150 ms |
| sidebar counts with 20 smart folders | 300 ms |

Everything must stay scoped to the reader, parameterized, and go through the one list path
(ADR 0011, hooks 4 and 5).

## Decision

**The language (`packages/query-lang`, GRAMMAR.md)**

- A hand-written lexer and recursive-descent parser produce the existing query tree, so
  search, smart folders, the API and (later) rules share one compiler.
- Errors carry the character range they concern, and a mistyped filter name gets a
  suggestion ("Did you mean folder:?").
- `printSearch` writes the standard form. Property tests check, over 15,000 random
  searches, that parsing it gives the same tree, and that typed text only ever reaches SQL
  as parameters (the SQL text is identical for every value).
- Names (`folder:`, `feed:`, `tag:`) are matched case-insensitively each time the search
  runs, not stored as ids, so a saved search reads as written.
- A minus keeps entries whose value is missing (`-author:x` shows authorless articles).
- Relative dates are resolved from a `now` the caller passes in.
- Search results are newest first by default; `sort:relevant` orders by `ts_rank_cd`, with
  position-based paging for the first 1,000 results.
- When a search with words finds nothing, it is run once more with trigram title matching,
  at a looser similarity of 0.45 for that statement only, and the result says it is a
  close match. That catches a slip in a longer word (`editon`), not swapped letters in a
  short one.

**The index**

- Two text-search configurations, both accent-insensitive (migration 0007):
  - `colophon_en`: English stems, for English entries and entries with no language;
  - `colophon_simple`: plain words, for other languages.
    Searches try both.
- `search_vector` (title A, summary B, body C) is written in the same transaction as the
  cleaned text. Full-text extraction replaces only the body part. Bodies are capped at
  100 KB of text.
- `SANITIZER_VERSION` 2 makes the existing sweep fill the index for stored entries.
- A trigram GIN index on titles serves `title:` and the close-match retry (migration 0008).

**Smart folders** are saved searches, in standard form:

- read as `smart:<id>` views, with any `sort:` they ask for;
- limited per reader (`QUOTA_MAX_SMART_FOLDERS`, default 50);
- every change is an event, so undo and its property test cover them;
- counts stop at 1,000 ("999+").

**Speed.** `pnpm perf:search` builds the library inside Postgres. Words come from a
5,000-word vocabulary picked log-uniformly, so a few words are in most articles and most
are rare. It then times searches, lists and counts through the same core functions as
the API, after a warm-up pass. It runs as a 20,000-article version in `pnpm check`, and at
full size in CI on main and phase branches.

The first full run missed every target. These changes, each found by reading the query
plans, fixed it:

1. **The reader's feeds and starred/saved entries go to Postgres as array parameters**
   (`loadVisibility`), not as subqueries. With a list, the planner intersects the feed
   index with the word index and reads only the reader's matches. A mid-frequency word went
   from 360 ms to 4 ms on 500,000 articles.
2. **Unread-only lists and smart-folder counts start from the reader's unread entries:**
   the entries past each subscription's watermark, plus those marked unread. These are
   fetched first and passed as a list, so the planner knows how few there are.
3. **Sidebar counts read only entries past each watermark** (an index range), not a feed's
   whole history.
4. **Very common words skip the word index.** Postgres's statistics on `search_vector` list
   the most common lexemes and their share of entries. A typed word whose lexemes are all
   held by at least 5% of entries is matched without the index (`search_vector || ''`).
   Marking two million matches cost more than checking the reader's own entries directly.
   The list is cached for 10 minutes; results are identical either way.
5. **JIT is off for app connections** (`-c jit=off` in `createDatabase`). Postgres compiled
   the 20-folder count query to machine code before running it, which added 2 s to a query
   that runs in 80 ms.

An index on publication date would make `after:` with a very common word faster still
(1.4 s to 20 ms in an experiment). After the changes above it was no longer needed for the
targets, so it is left out until a real workload asks for it.

## Results

5,000,000 articles, 25,000 feeds, 500 readers × 150 feeds, Postgres defaults (except JIT),
2 CPU cores:

|                                       | first run, 95% within | final, 95% within | median | target |
| ------------------------------------- | --------------------- | ----------------- | ------ | ------ |
| searches (330)                        | 145 ms                | **136 ms**        | 24 ms  | 300 ms |
| lists and smart folders (240)         | 164 ms                | **128 ms**        | 20 ms  | 150 ms |
| sidebar counts, 20 smart folders (30) | 1,819 ms              | **113 ms**        | 93 ms  | 300 ms |

The first column already includes fixes 1 and 3; before them, even a 500,000-article library
missed every target.

**What CI checks (changed 2026-12-23).** GitHub's shared runners can't judge milliseconds.
Three runs measured lists at 166, 153 and 318 ms; the last two ran identical code. So CI
reports times (`PERF_TIMES=report`) and fails on the work the database does, which doesn't
depend on the machine. The limits are about 1.5 times the heaviest request measured:

|          | pages read, heaviest | limit   | rows scanned, heaviest | limit   |
| -------- | -------------------- | ------- | ---------------------- | ------- |
| searches | 32,583               | 50,000  | 265,217                | 400,000 |
| lists    | 41,460               | 62,000  | 269,398                | 400,000 |
| counts   | 93,982               | 140,000 | 137,978                | 210,000 |

Switching off the common-word fix on purpose raised searches and lists to 489,000 pages and
5,000,000 rows, so the check fails as it should. Checking only the 95% figure for pages
missed it, which is why the heaviest request and both counts are used.

What this can't see: slowness that touches no extra rows, such as Postgres compiling queries
(checked separately: JIT must be off) or slow code in the app. Runs outside CI still enforce
the times, and Phase 10's load test must confirm 150 ms and 300 ms on the production server.

Building the library takes about 8 minutes.

## Consequences

- Every list request makes one or two small extra queries first (the reader's feeds,
  flagged entries, or unread ids). These cost a few milliseconds and are what make the main
  query cheap.
- A reader with tens of thousands of unread entries sends a long id list. That is fine at
  the sizes measured; if it ever isn't, the unread set can move to a temporary table with
  statistics.
- The common-word cutoff depends on table statistics, which `ANALYZE` (autovacuum)
  refreshes. On a fresh, unanalyzed database every word uses the index, as before.
- The library is synthetic: by construction its commonest word is in about 89% of articles
  and its 20th in about 14%. Entries are short (26 words, no body text), so real articles
  will have larger search vectors. Real traffic may behave differently; Phase 10 checks it.
- Tags are not part of search text; `tag:` filters by them.
