# ROADMAP.md

Phased implementation plan. Each phase delivers a **complete, tested subsystem** with explicit
exit criteria. Phases are sequential unless marked otherwise. Do not start a phase without
approval (see CLAUDE.md §2).

**Status legend:** ⬜ not started · 🟨 in progress · ✅ done

| #   | Phase                                                                     | Milestone | Status |
| --- | ------------------------------------------------------------------------- | --------- | ------ |
| 0   | Foundation & tooling                                                      | v1        | ✅     |
| 1   | Data model & foundational hooks                                           | v1        | ✅     |
| 2   | Identity, auth, quotas & rate limiting                                    | v1        | ✅     |
| 3   | Safe fetcher & scheduler                                                  | v1        | ✅     |
| 4   | Parsing, normalization, identity & revisions                              | v1        | ✅     |
| 5   | Content pipeline: sanitize, de-track, link graph, extraction, image proxy | v1        | ✅     |
| 6   | Subscriptions, organization, read state, undo, OPML                       | v1        | ✅     |
| 7   | Query language, search & smart folders                                    | v1        | ✅     |
| 8   | Reader web app (keyboard-first, realtime, PWA basics)                     | v1        | ✅     |
| 9   | Engagement: hygiene stats & spaced resurfacing                            | v1        | ✅     |
| 10  | Production hardening & launch                                             | v1        | 🟨     |
| 11  | AI platform + summaries & briefings                                       | v1.x      | ⬜     |
| 12  | Editions & Time-boxed Sessions                                            | v1.x      | ⬜     |
| 13  | Skim-to-depth & "Why am I seeing this"                                    | v1.x      | ⬜     |
| 14  | Backlinks/discussion, trial subscriptions, watch an article               | v1.x      | ⬜     |
| 15+ | Later: NL rules, citation discovery, follow people, audio, perspectives   | later     | ⬜     |

**Capacity sanity check (v1):** 25k feeds at a ~1 h average interval ≈ 7 fetches/s, most of
them 304s. A single VPS (4–8 vCPU, 8–16 GB RAM) handles this comfortably; the design goal is
correctness and politeness, not raw throughput.

---

## Phase 0 — Foundation & tooling

**Goal:** an empty-but-real monorepo where every later phase can add code with tests, CI,
and a working local environment.

**Scope**

- pnpm workspaces + Turborepo; package skeletons from CLAUDE.md §4 (empty exports + one test each).
- TS config (strict), ESLint (incl. import-boundary and "no direct fetch" rules), Prettier.
- `packages/config` (Zod-validated env), `packages/observability` (pino, OTel, Prometheus registry).
- `packages/testing`: injectable `Clock`, seeded RNG, Testcontainers helpers (Postgres w/
  `pg_trgm`, `unaccent`, `pgvector`; Redis), fixture HTTP server skeleton.
- Docker Compose (dev): Postgres, Redis, SeaweedFS (S3), Caddy; app Dockerfiles (multi-stage, non-root).
- CI (GitHub Actions): install, typecheck, lint, unit + integration tests, build images,
  gitleaks secret scan.
- Git hooks (lefthook or husky): pre-commit runs gitleaks + lint-staged; commit-msg checks
  Conventional Commits.
- `.env.example` documenting every config variable with safe placeholder values.
- `docs/adr/0001-monorepo-and-stack.md`.

**Exit criteria**

- `pnpm dev` brings up deps + placeholder api/web/worker/scheduler; `/api/health` returns 200 via Caddy.
- `pnpm check` green locally and in CI, including one Testcontainers integration test.
- Lint fails on a deliberate direct `fetch` import outside `packages/fetcher`.

---

## Phase 1 — Data model & foundational hooks

**Goal:** the full v1 schema, including the five hooks, with migrations and repository tests.

**Scope (tables, abbreviated)**

- Identity: `users`, `sessions`, `api_tokens` (schema only; logic in Phase 2).
- Feeds: `feeds` (url, canonical_url, site_url, title, etag, last_modified, body_hash,
  next_fetch_at, interval_seconds, ewma_gap_seconds, health_state, consecutive_failures,
  last_error_class, websub fields reserved), `fetch_log` (per fetch: status, timings, bytes,
  error class, raw payload object key).
- Entries: `entries` (bigint id, feed_id, identity_key, guid, url, canonical_url, title,
  author, published_at, ingested_at, content_hash, summary_html, content_html,
  sanitizer_version, extracted_html, extractor_version, word_count, lang, tsvector column),
  `entry_revisions`, `entry_enclosures`.
- Hooks: `user_events` (partition-ready), `entry_links`, raw payload references,
  `folders.delivery_schedule` (nullable JSON), `smart_folders.query` (text, validated later).
- User state: `subscriptions` (custom title, folder, `read_watermark_entry_id`,
  `trial_until` reserved), `folders`, `tags`, `entry_tags`, `entry_user_state`
  (read override, starred_at, saved_at, resurface_at, last_resurfaced_at),
  `user_view_markers` ("since you last looked" per view).
- Platform: `outbox`, `quota_usage`, `ai_usage` (reserved).
- Domain services in `packages/core` write state and events in one transaction; `packages/db`
  holds schema, migrations, and client only. Factories live in `@colophon/db/testing` (ADR 0005).

**Tests**

- Migrations apply cleanly up from zero; schema snapshot test.
- Read-state invariants (property tests): watermark + exceptions produce the same unread set
  as a naive per-row model across random operation sequences.
- Every state-mutating repository function writes a matching `user_events` row in the same
  transaction (asserted by test helper).

**Exit criteria:** schema reviewed and approved; ADR on sparse read state and event log; all
repository tests green.

---

## Phase 2 — Identity, auth, quotas & rate limiting

**Goal:** safe public sign-up and sessions, plus the limits that keep a free public app alive.

**Scope**

- Email + password sign-up (argon2id), email verification **required before sign-in**, password reset, sessions
  (httpOnly cookies), logout everywhere, account deletion (hard delete of user data).
- Pluggable email sender (SMTP in prod, captured in dev/tests).
- `packages/rate-limit`: Redis token buckets and sliding windows; per-IP signup/login
  throttles; per-user API rate limits; quota checks (`maxSubscriptions`, `maxOpmlEntries`,
  `aiTokensPerMonth`) with typed `QuotaExceeded` errors.
- Fastify plugins: auth guard, Zod validation, consistent error envelope, request IDs.
- Optional bot protection hook at signup (provider decided later; interface now).

**Tests:** authz isolation suite (user A cannot touch user B's resources, by construction for
every route added later); brute-force throttling; quota boundary tests; session fixation and
CSRF checks (SameSite + origin check on mutations).

**Exit criteria:** E2E sign up → verify → log in → log out; rate limits observable in metrics.

**Status (done, 2026-12-19):** CI runs sign up → email (Mailpit) → verify → log in → log out
against the full Docker stack; rate-limit and quota decisions are exported as Prometheus
metrics. Notes: the browser-level (Playwright) version of this flow arrives with the web app
in Phase 8, as does the `/reset-password` page; OPML and AI quotas are configured now and
enforced when those features land (Phases 6 and 11). See ADR 0006.

---

## Phase 3 — Safe fetcher & scheduler

**Goal:** polite, safe, restartable polling for 25k feeds.

**Scope**

- `packages/fetcher`: SSRF guard (block private/loopback/link-local/metadata ranges,
  re-validate post-DNS and per redirect), conditional GET (ETag / Last-Modified),
  body-hash fallback, gzip/br, size and time caps, redirect policy (persist 301/308 after N
  consistent observations; never 302/307), honest User-Agent with contact URL and
  subscriber count, error classification.
- `apps/scheduler`: SKIP LOCKED claim loop with leases, deterministic BullMQ job IDs, jitter,
  priority boost for feeds with recently active subscribers.
- Adaptive interval (EWMA, clamps, server hints), health state machine with capped
  exponential backoff, `Retry-After` honored.
- Per-domain token buckets (PSL-based keys + shared-host overrides) and concurrency caps;
  re-delay jobs on empty buckets.
- `fetch_log` + raw payload storage in S3-compatible object storage (SeaweedFS locally) with retention; add an S3 identities config so local credentials are exercised (ADR 0002).
- Metrics: fetches by result class, 304 ratio, scheduler lag (now − next_fetch_at), per-domain throttle events.

**Tests:** full fixture-server matrix (CLAUDE.md §7); SSRF negative tests incl.
redirect-to-169.254.169.254 and DNS rebinding simulation; scheduler fake-time tests (no feed
starves, no double-claims across two scheduler instances); backoff curve tests.

**Exit criteria:** synthetic farm of 25k fixture feeds runs 24 simulated hours with zero
missed-by-more-than-interval deadlines and per-domain limits never exceeded.

**Status (done, 2026-12-21):** the farm ran 25,000 feeds × 24 simulated hours: 287,312
fetches across 6,825 sites, 0 missed deadlines, 0 allowance violations (worst lateness
102 s), checked by an independent replay of every site's allowance; it runs in CI on main
and phase branches (`pnpm farm`). The Docker stack check drives scheduler → queue → worker
→ database and confirms the SSRF guard. Notes: feed-level hints (`<ttl>`,
`sy:updatePeriod`) and posting-date intervals arrive with the parser in Phase 4; reviving
dead feeds and merging feeds that redirect to the same place are Phase 6. See ADRs 0007
and 0008.

---

## Phase 4 — Parsing, normalization, identity & revisions

**Goal:** any real-world feed becomes clean canonical entries, deduplicated and versioned.

**Scope**

- `packages/feed-normalizer`: RSS 0.9x/1.0 (RDF)/2.0, Atom 0.3/1.0, JSON Feed 1.x;
  namespaces (`content:encoded`, `media:*`, `itunes:*`, `dc:*`, `sy:*`); encoding detection
  (BOM → HTTP charset → XML decl); malformed-XML recovery; `xml:base` + relative URL
  resolution; lenient dates with future-date clamping.
- Feed autodiscovery from HTML (`<link rel="alternate">`, common paths) for subscribe and OPML.
- Identity: GUID → canonical URL (tracking params stripped) → hash(title + date); content
  hash distinguishes update vs new; updates write `entry_revisions`.
- Mass re-GUID guard: if an unusually large fraction of a fetch looks "new", quarantine and
  compare by canonical URL/title before inserting.
- Ingest transaction: upsert entries, write outbox rows for post-processing, update feed
  metadata and scheduling stats.

**Tests:** golden corpus (target ≥ 150 real feeds incl. known-broken ones); fast-check "never
throws, always returns valid canonical schema"; identity/dedup scenario tests; revision tests.

**Exit criteria:** corpus 100% passing; ingest of the 25k synthetic farm produces no duplicate
entries under repeated fetches.

**Status (done, 2026-12-21):** the corpus has 316 feeds (289 from feedparser, 12 from
gofeed, 15 handmade platform quirks) with reviewed golden output; all pass (the two
expected rejections, an empty document and a non-feed, are recorded as such). Property
tests run 7,000+ random and hostile inputs without a throw. The farm now serves real RSS,
Atom, JSON Feed, and ID-less RSS with edits and mid-run ID changes, through the outbox
relay, parser, and ingest: 25,000 feeds × 24 simulated hours, 219,360 fetches, 144,529
documents parsed, 536,357 entries, 0 parse errors, 0 duplicates or gaps (493 sites
re-issued their IDs; the guard rematched them), 0 missed deadlines. The farm found one real
bug (rematched entries kept their old ID), fixed with a test first. The sanitized
`content_html` and the link graph come in Phase 5. See ADR 0009.

---

## Phase 5 — Content pipeline

**Goal:** everything shown to users is safe, private, and processed once, re-runnable later.

**Scope**

- `packages/content`: DOMPurify allowlist (text, links, images, tables, code, figures,
  allowlisted video embeds), `rel="noopener noreferrer"` on links, lazy-image normalization,
  **tracker stripping** (1×1 pixels, known tracker domains, `utm_*` and similar params) and
  **link de-cloaking** (unwrap known redirectors; bounded, via fetcher, cached), with a
  per-entry "stripped" report.
- **Link graph** extraction into `entry_links`.
- `packages/extractor`: Readability full-text extraction, per-feed toggle, caching,
  paywall/empty-result detection, versioned output; snapshots stored in object storage.
- Signed image proxy endpoint (size/type limits, caching, SSRF-safe via fetcher).
- Outbox-driven workers with idempotent stages; reprocess command for version bumps.
- App-wide CSP.

**Tests:** sanitizer XSS corpus (OWASP-style vectors) — all neutralized; tracker-stripping
fixtures; extraction fixtures; reprocessing idempotency.

**Exit criteria:** zero XSS vectors survive; reprocessing a feed with a bumped sanitizer
version updates all entries without duplication.

**Status (done, 2026-12-22):** 348 XSS vectors (DOMPurify and OWASP, plus feed-specific
cases) are neutralized: nothing executes with scripts enabled, no unsafe element, attribute
or scheme survives, and cleaning again changes nothing. A property test over random hostile
markup holds the same (5,000 cases once, 400 in every check). Reprocessing 10,000 entries
after a version bump updates all of them with no duplicate entries or links, and a repeat
sweep queues nothing. Also built: tracker removal, link unwrapping (offline and polite
network lookups), the link graph, Readability full text for teaser feeds with page
snapshots, the signed image proxy, and an app-wide CSP (nonce-based on web pages). The CI
stack check drives an entry through the content worker and checks the headers. Notes:
showing full text vs the feed's version is a reader choice for Phases 6/8; image resizing
is deferred (no native dependencies in v1). See ADR 0010.

---

## Phase 6 — Subscriptions, organization, read state, undo, OPML

**Goal:** the complete reader domain behind a tested API.

**Scope**

- Subscribe (URL or site URL with autodiscovery, quota-checked), unsubscribe, rename, move.
- Folders (nested one level), tags, bulk operations.
- Read/unread/star/save; mark-all-read by feed/folder/view (watermark-based); "since you
  last looked" markers per view, synced server-side.
- **Global undo:** `POST /undo` reverses the user's most recent undoable event group
  (e.g. "mark 300 read") via compensating events; undo history window configurable.
- OPML import (async job, progress via SSE, dedup, autodiscovery for site URLs,
  per-line error report) and export (folders + tags round-trip).
- SSE channel for per-user realtime updates (new entries, counts, job progress).

**Tests:** API tests per endpoint incl. authz isolation; undo property test (apply random
action sequence then undo all → original state); OPML round-trip on messy real-world files.

**Exit criteria:** an API-only client can do everything a reader needs; undo works for every
user-state mutation.

**Status (done, 2026-12-22):** the reader API is complete and tested.

- Following feeds by pasting a site or feed address, rename, move, unfollow, and retrying
  broken feeds.
- Folders (one level), tags, and read/star/save in bulk.
- Mark all read for any view, up to what the reader had loaded.
- Unread counts that match the lists.
- Server-side "where I left off" markers.
- Global undo (24 h, 50 steps) for every kind of change. A property test applies random
  action sequences, undoes them all, and checks that everything is back as it was.
- OPML import as a resumable worker job with a per-line report; one undo removes the
  whole import.
- OPML export.
- Live updates over server-sent events.
- Nightly merging of duplicate feeds.
- New subscriptions start with 10 unread.

API tests cover every route, including that one reader can never see or change
another's data. An API-only walkthrough runs in the tests and through Caddy in CI. The
typed filter tree and its SQL compiler were pulled forward from Phase 7 (approved), so
every list already goes through query-lang. One deviation: tags don't round-trip through
OPML, because in Colophon they belong to articles and OPML lists feeds; they will go into
the full account export. See ADR 0011.

---

## Phase 7 — Query language, search & smart folders

**Goal:** one query language powering search, smart folders, and list endpoints.

**Scope**

- Grammar (documented in `packages/query-lang/GRAMMAR.md`): free text, `"phrases"`,
  `-negation`, `OR`, parentheses; fields `feed:`, `folder:`, `tag:`, `is:unread|read|starred|saved`,
  `author:`, `title:`, `after:`/`before:` (absolute and relative, e.g. `after:7d`),
  `lang:`, `has:enclosure|image`, `domain:`.
- Hand-written lexer + recursive-descent parser → AST → validator (complexity/depth limits)
  → parameterized SQL compiler (FTS with weights title A / summary B / content C,
  `pg_trgm` fallback, `unaccent`).
- Smart folders = saved queries with unread counts; list endpoints accept `q`.
- Friendly error messages with position info; pretty-printer for round-trips.

**Tests:** parser property tests (parse ∘ print ∘ parse = parse); compiler snapshot tests;
SQL injection fuzzing; query performance tests on a seeded 5M-entry dataset (p95 targets set
in the phase plan).

**Exit criteria:** search and smart folders return correct, user-scoped results within
latency targets on the seeded dataset.

**Status (done, 2026-12-22):** the search language is live: words, phrases, minus, OR,
brackets and every listed filter, plus `sort:` and a close-match retry for typos. Errors
point at the exact spot with a suggestion. Parse and print round-trip, and typed text only
reaches SQL as parameters (property tests, 15,000 random searches).

Search runs through the same list path as everything else. It is accent-insensitive,
understands English word endings, and treats other languages word for word. Smart folders
are undoable saved searches with capped unread counts. Tests at every level check that one
reader never sees another's results.

On 5,000,000 articles (25,000 feeds, 500 readers × 150 feeds), 95% of requests finish
within: searches 136 ms (target 300), lists and smart folders 128 ms (150), sidebar counts
with 20 smart folders 113 ms (300). GitHub's shared machines vary twofold on identical code,
so CI limits how much work the database does and only reports times; Phase 10 confirms the
times on the server.

Getting there took five fixes found in the query plans: the reader's feeds passed as lists,
unread-first lists and counts, watermark-range counts, common words kept off the word
index, and JIT off. `pnpm perf:search` runs in CI on main and phase branches. Notes: tags
aren't searchable text (`tag:` filters by them); an index on publication date was tried and
left out as unneeded. See ADR 0012.

---

## Phase 8 — Reader web app

**Goal:** a fast, keyboard-first reader on top of Phases 6–7, built to the UI & design
rules in CLAUDE.md.

**Step 8a — Static visual prototype (review gate)**

- Design tokens (`tokens.css`, light + dark), type scale, and font choices.
- Static screens with sample articles and no backend: three-pane reader, entry list
  (comfortable + compact), article view, command palette, shortcut help overlay,
  empty/loading/error states, narrow/mobile layout — all in both themes.
- Deliver screenshots; iterate on accent color, sans family, density, and spacing with the
  owner. **Wiring real data (8b) starts only after the owner approves the prototype.**
- Note: 8a has no backend dependency and could be pulled earlier if the owner asks.

**Step 8b — Wire to real data**

- Next.js app: auth screens, three-pane layout (sidebar / list / reader) with responsive
  single-pane mobile layout.
- Shortcut registry (j/k, o, m, s, b, u for undo, g-prefixed navigation, / for search) +
  command palette + generated help overlay.
- Virtualized entry list; optimistic updates with rollback; SSE live updates; "since you last
  looked" divider; undo toast wired to server undo.
- Reader view: sanitized content, full-text toggle, tracker report, proxied images,
  typography settings.
- Subscription management, OPML import/export UI with progress, smart folder editor with
  live query validation.
- PWA basics: installable manifest, offline shell, cached recent entries (read-only offline).

**Status (done, 2026-12-24):** the owner chose a plain white look with one green accent (Inter, two
columns, small photos), the stamp wordmark, and the shelf as the end screen. All five parts of
8b are built and tested in the browser: accounts and settings, reading, organizing, search, and
first visit, installing, offline reading and accessibility (ADRs 0013, 0014). After the owner's
own first try, starting no longer needs a website's address: readers pick from websites by
topic, and any search word also offers news, Medium and Hacker News feeds (ADR 0015). Added at the
owner's request on 2026-12-24: Explore, new articles from websites one doesn't follow (ADR 0016),
and 54 topics in groups. **Done:** the owner confirmed the
confusion test with a first-time user on 2026-12-24.

**Tests:** component tests for shortcut registry and list state; Playwright E2E for critical
flows, keyboard-only; accessibility checks (axe) on main screens.

**Exit criteria:** a new user can sign up, import OPML, and read entirely by keyboard;
Lighthouse PWA installable; no axe violations of serious/critical level; the confusion test
(CLAUDE.md, UI clarity rules) passes: a first-time user finds every core action unaided.

---

## Phase 9 — Engagement: hygiene stats & spaced resurfacing

**Goal:** the first two "finish, don't hoard" features, built on the event log.

**Scope**

- **Subscription hygiene:** per-feed stats from `user_events` (items received, opened,
  starred, skipped, read rate, last engaged), rolled up by a maintenance job; "feeds you
  never read" suggestions with one-click unsubscribe/move; feed health surfaced alongside.
- **Spaced resurfacing:** saved-but-unread items get `resurface_at` on an expanding schedule
  (e.g. 3d → 1w → 3w → archive prompt); a "Resurfaced" view and keyboard keep/read/drop;
  per-user settings to tune or disable.

**Tests:** stats rollup correctness from synthetic event streams; resurfacing schedule tests
with fake clock.

**Exit criteria:** both features usable end-to-end; rollup job cost bounded (measured on seeded data).

**Status (done, 2026-12-24):** built (ADR 0017). Saved articles come back under "Worth another look"
after 3 days, a week and 3 weeks, to keep, read or let go; "Tidy up" lists feeds that are never or
hardly opened, or stopped working, with one-click stop, move or keep, and shows the numbers for
every feed. Counting 50,000 subscriptions over 750,000 articles takes about 1.5 seconds.

---

## Phase 10 — Production hardening & launch

**Goal:** safe to open to the public.

**Ask the owner before this phase starts** (in the Phase 9 wrap-up, so nothing blocks):
the email service for sign-up and reset emails (e.g. Postmark, Resend, Amazon SES,
Mailgun), the domain name the app and its emails use, and the VPS provider and size.

**Scope**

- Production Compose profile: resource limits, healthchecks, restart policies, log rotation.
- Backups: nightly `pg_dump` + WAL archiving (or equivalent) to off-box object storage;
  **tested restore** runbook.
- Retention jobs (fetch_log, raw payloads, old unstarred entries), table partitioning for
  hot tables.
- Dashboards + alerts: scheduler lag, error-class spikes, queue depth, DLQ size, DB size,
  disk, p95 API latency.
- Minimal admin console: user lookup, disable account, feed health overrides, quota overrides.
- Legal/basics: privacy policy, terms, abuse contact, data export for users (OPML + starred JSON).
- Load test: 500 simulated users + 25k feeds for 24 h.
- Confirm the search targets on the production server (CI checks database work, not
  time, ADR 0012): lists and smart folders p95 under 150 ms, searches and counts 300 ms. Tune Postgres
  memory settings first; they are still defaults.
- Security review pass: dependency audit, header check, authz suite re-run, SSRF/XSS suites.

**Exit criteria:** load test meets targets; restore drill succeeds; security checklist signed
off. **v1 launches.**

**Status (built 2026-12-24, not launched):** everything runs on one free server (ADR 0018,
`docs/server.md`): https, limits and restarts per part, encrypted nightly backups with a practised
restore, clean-up of old data, health checks with emails, an admin page, privacy, terms and data
export. As agreed with the owner, the load test used the free server's size instead of 25k feeds
for 24 h: 300 people reading at once with 95% of answers within 40 ms; sign-ups stop at 300
accounts. Searches took 39 ms, lists 34 ms and counts 52 ms (95%) on 1.5 million articles; still to
be confirmed on the server itself.

**Security review:** no known vulnerability in what runs in production (`pnpm audit --prod`); one
moderate one in a development tool that never runs as a server. Authorization, SSRF and XSS suites
pass, admin routes are closed to others, and nothing but Caddy has an open port. Reddit ended its
feeds and was taken out; Google News allows personal, non-commercial use only.

**All checks passed (2026-12-27):** `pnpm ci:local` on the owner's computer, including the complete
Docker stack and the server's setup, backup and restore. GitHub's own run waits for free minutes.

**On the internet (2026-12-28):** installed at https://colophonreader.app (`docs/server.md`). The
owner then asked for a front page, light by default, and signing in with Google or an emailed link
(ADR 0019). The same evening: Google sign-in used for real, the first admin, a backup
opened with the owner's key, and an outside watcher every 5 minutes.

**Still open:** one quiet day of running, and seeing an emailed sign-in link arrive.

---

## Phase 11 — AI platform + summaries & briefings (v1.x)

**Scope**

- `packages/ai`: `AiProvider` interface (chat, structured output, embeddings), adapters for
  a hosted API and Ollama; per-feature model config; timeouts, retries, circuit breaker.
- Metering + quotas (`ai_usage`), user-visible usage page, admin global spend cap.
- Per-entry summaries/key points (cached, generated on demand or for opted-in folders).
- **"Catch me up" briefings** per folder/smart folder with citations to entry IDs; grounding
  check rejects outputs citing unknown IDs.
- Embeddings into `pgvector` (opt-in, quota-aware) for later features.

**Exit criteria:** app fully functional with AI disabled; quotas enforced; briefing citation
validity tested on fixture data with a mocked provider.

---

## Phase 12 — Editions & Time-boxed Sessions (v1.x)

**Scope**

- **Editions:** UI for `folders.delivery_schedule` (timezone, days, times); timeline function
  holds items until their edition; edition-ready notifications (in-app, optional email);
  per-edition "done" state; DST-correct scheduling.
- **Time-boxed Sessions:** "I have N minutes" → queue built from reading-time estimates,
  priorities (starred feeds, editions due, resurfaced items, quiet feeds), and a clear
  completion screen; session history in `user_events`.

**Tests:** timezone/DST matrix; queue builder property tests (never exceeds budget beyond
tolerance, deterministic for a seed).

---

## Phase 13 — Skim-to-depth & "Why am I seeing this" (v1.x)

**Scope**

- Depth levels per item: headline → gist (first-sentence extractive, AI optional) → key
  points (AI, cached) → full text; keyboard moves within levels.
- Provenance on every item: feed, folder, smart folder query match, edition, resurfacing
  reason, session selection reason — computed from the query layer and event log.

---

## Phase 14 — Backlinks/discussion, trial subscriptions, watch an article (v1.x)

**Scope**

- **Backlinks:** "N feeds you follow linked to this" from `entry_links` (per-user scoped);
  discussion links (Hacker News / Lobsters / Reddit) via their public APIs, cached and
  rate-limited through the fetcher.
- **Trial subscriptions:** `trial_until` on subscriptions; end-of-trial engagement summary
  with keep/drop prompt.
- **Watch an article:** notify on new revisions (from `entry_revisions`) with a diff view;
  "remind me in N days" snooze.

---

## Phase 15+ — Later

Ordered by dependency; each gets its own detailed phase plan when approved.

- **Rules engine + natural-language rules:** deterministic rules compiled via `query-lang`,
  with backtesting preview over the last 30 days; NL rules add an AI classifier action.
- **"Blogs your blogs cite":** domain-level aggregation of `entry_links` across a user's
  subscriptions → feed suggestions via autodiscovery.
- **Follow people:** author entity resolution across feeds and sites.
- **Audio queue as private podcast:** TTS via `packages/ai`, private tokenized podcast feed.
- **Multiple perspectives:** story clustering (embeddings + title similarity) then
  per-cluster framing comparison with citations.
- **Not yet scheduled:** WebSub push, Google Reader/Fever API, native mobile, page-to-feed,
  newsletter-to-feed.
