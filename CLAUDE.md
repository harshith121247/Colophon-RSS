# CLAUDE.md

Guidance for Claude (and humans) working in this repository. Read this file fully before
making changes. The phased plan lives in `ROADMAP.md`; the current phase is the only scope
you work in unless told otherwise.

---

## 1. What we are building

**Colophon** — a public, multi-user, web-first RSS platform (free tier only, no billing) that treats reading
as something you _finish_, not an inbox you fall behind on. Signature features: Editions
(scheduled folder delivery), Time-boxed Sessions, global undo, a unified query language,
subscription hygiene, and spaced resurfacing of saved items. AI is optional, pluggable,
quota-limited, and never required for the core reader to work.

**v1 target:** single VPS via Docker Compose, ~100–500 users, ~10k–25k feeds, architected so
each service can be scaled out independently later.

---

## 2. Workflow rules for Claude

1. **Work one roadmap phase at a time.** Do not start the next phase, or pull work forward
   from a later phase, without explicit approval. If a later-phase need affects the current
   design, note it in the PR/summary instead of building it.
2. **Plan before coding** any change touching more than one package: list files, schema
   changes, and tests you will add. Wait for approval on schema changes.
3. **A phase is done only when** its exit criteria in `ROADMAP.md` pass, `pnpm check`
   (typecheck + lint + test) is green, and docs/ADRs are updated.
4. **Never weaken a safety control** (SSRF guard, sanitizer allowlist, quotas, rate limits,
   auth checks) to make a test pass. Fix the test or ask.
5. **Record decisions.** Any non-obvious architectural choice gets a short ADR in
   `docs/adr/NNNN-title.md` (context, decision, consequences).
6. **Keep this file current.** When a convention changes, update CLAUDE.md in the same PR.
7. Do not add dependencies casually. New runtime deps need a one-line justification in the
   PR description; prefer the standard library and existing deps.
8. **Always end with a plain-English summary.** Whenever you finish implementing a task,
   file, or phase, give the project owner a short summary (no jargon dumps, no full code
   recaps) covering:
   1. **What you built** — which files/components were added or changed.
   2. **What it does and how it connects** — its job in plain words, and how it fits into
      the rest of the app (what calls it, what it calls, what depends on it next).
   3. **How to verify it** — exact commands to run, what output or behavior to expect, and
      any manual check (URL to open, action to try) that proves it works.

### Working agreement (pace)

The project owner gives about one focused hour a day, so optimize for their review time:

- **One plan per phase.** At the start of each phase, send a single plan (files, key
  decisions, tests, open questions). Once approved, build the whole phase without stopping
  for small confirmations; ask only when a decision is genuinely theirs or a schema change
  goes beyond the approved plan.
- **Explain simply first.** Every phase plan opens with a short, plain-English explanation
  of what the phase builds and why it matters: no jargon, everyday comparisons welcome,
  understandable by someone who doesn't write code. Only then come the technical details
  (files, schema, decisions, tests). The same applies to any proposal the owner must
  approve.
- **Their hour is for verifying, not watching.** Deliver work in reviewable chunks, each
  ending with the §2.8 summary and exact verification commands.
- **Raise decisions early.** Flag anything needing their input one or two phases ahead
  (e.g. visual style before Phase 8; VPS, domain, and email provider before Phase 10) so it
  never blocks work.
- **v1 first.** Do not start v1.x or later work until v1 is launched, unless the owner says
  otherwise.

### Version control

- **Commit after every completed and tested task or milestone.** One logical change per
  commit, using Conventional Commits: `type(scope): summary` (e.g.
  `feat(fetcher): add conditional GET with ETag support`, `fix(normalizer): …`,
  `test(query-lang): …`, `chore(infra): …`, `docs: …`). Add a short body explaining _why_
  when it isn't obvious.
- **Never commit broken code, failing tests, or secrets.** `pnpm check` must be green before
  every commit. `.env` files, keys, tokens, and credentials are never committed—only
  `.env.example` with placeholder values. A secret scanner (gitleaks) runs as a pre-commit
  hook and in CI; never bypass it (`--no-verify` is forbidden).
- **Branches:** `main` is always releasable. Each phase is built on its own branch
  (`phase/<n>-<short-name>`, e.g. `phase/0-foundation`) and merged into `main` when the
  phase's exit criteria pass and CI is green: on GitHub, or, while GitHub's free minutes are used
  up, with `pnpm ci:local` on the owner's computer (owner decision, 2026-12-26).
- **Pushing:** push to GitHub when the project owner confirms, and always at the end of a
  phase. Never force-push `main`; never rewrite history that has been pushed.
- **Two repositories:** work happens in the private one. The public copy (`colophon-reader`, AGPL-3.0) is
  written only by `tooling/publish/publish.sh`, without history. Private facts about the owner or our
  server go in `docs/private/`, nowhere else.

---

## 3. Tech stack

| Concern                | Choice                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| Language               | TypeScript (strict) everywhere, current Node LTS                                           |
| Monorepo               | pnpm workspaces + Turborepo                                                                |
| Web                    | Next.js (App Router) + React; TanStack Query for server state; virtualized lists           |
| API                    | Fastify, Zod schemas (shared with web via `packages/contracts`)                            |
| Workers                | Node processes consuming BullMQ queues                                                     |
| Queue / cache / limits | Redis + BullMQ                                                                             |
| Database               | PostgreSQL: FTS (`tsvector`, GIN, `unaccent`, `pg_trgm`), `pgvector` (enabled, used later) |
| ORM / migrations       | Drizzle ORM + drizzle-kit                                                                  |
| Feed parsing           | Tolerant XML parser + **our own normalizer** (`packages/feed-normalizer`)                  |
| Sanitization           | DOMPurify (server-side, linkedom/jsdom) with a strict allowlist                            |
| Extraction             | Mozilla Readability                                                                        |
| Object storage         | S3-compatible (SeaweedFS in Compose, ADR 0002) for snapshots, proxied images, exports      |
| Reverse proxy          | Caddy (TLS, routes `/api/*` → API, everything else → web)                                  |
| Testing                | Vitest, fast-check, Testcontainers (Postgres, Redis), Playwright                           |
| Observability          | pino structured logs, OpenTelemetry traces, Prometheus metrics                             |

Pin exact dependency versions. Use the latest stable versions at scaffold time.

Current pins and their reasons are in ADR 0001: Node 26 LTS, pnpm 12, **TypeScript 6.0**
(typescript-eslint does not support TS 7 yet), and `@prometheus-io/client` (the official
successor to `prom-client`). Install scripts are deny-by-default via `allowBuilds` in
`pnpm-workspace.yaml`; never add `minimumReleaseAgeExclude` entries to rush a fresh release (`pnpm install` can add
one by itself for a day-old version: remove it and pin an older release).

**Shared primitives:** `Clock` and `Random` interfaces live in `@colophon/contracts`; fakes
(`FakeClock`, `seededRandom`) live in `@colophon/testing` (ADR 0003).

---

## 4. Repository layout

```
apps/
  web/            Next.js reader UI (PWA-capable)
  api/            Fastify HTTP API + SSE endpoint
  worker/         BullMQ consumers (fetch, process, extract, ai, maintenance)
  scheduler/      Claims due feeds from Postgres and enqueues fetch jobs (singleton-safe)
packages/
  contracts/      Zod schemas + inferred types shared by api/web (request/response DTOs)
  db/             Drizzle schema, migrations, query helpers, test fixtures
  core/           Domain logic (subscriptions, read state, events/undo, editions, sessions)
  fetcher/        Safe HTTP client: SSRF guard, conditional GET, redirects, size/time limits
  rate-limit/     Redis token buckets (per-domain, per-user, per-IP) and quotas
  feed-normalizer/ RSS 0.9x/1.0/2.0, Atom 0.3/1.0, JSON Feed 1.x → canonical entry schema
  content/        Sanitizer, tracker stripping, link de-cloaking, link-graph extraction
  extractor/      Full-article extraction (Readability)
  query-lang/     Query language: lexer, parser, AST, validator, SQL compiler
  ai/             Provider interface (hosted + Ollama), usage metering, quotas
  config/         Typed env config (Zod-validated), feature flags
  observability/  Logger, metrics, tracing setup
  testing/        Shared test utilities: fixture HTTP server, clock, factories, containers
tooling/          Build script for Node apps, tests that prove the lint architecture rules,
                  ci/ (the checks GitHub and `pnpm ci:local` share)
infra/
  docker/         Dockerfiles, compose files, Caddyfile
  server/         the real server: compose file, https, setup, backups, `colophon` command
docs/
  adr/            Architecture decision records
fixtures/
  feeds/          Real-world feed corpus (golden files) incl. malformed/edge cases
```

**Dependency direction:** `apps/*` → `packages/*`. `core` may depend on `db`, `query-lang`,
`contracts`. Low-level packages (`fetcher`, `feed-normalizer`, `content`, `query-lang`,
`rate-limit`) must not import `db` or `core`. No circular imports (enforced by lint).

---

## 5. Architecture rules (non-negotiable)

### Data ownership

- **Feeds and entries are global; user state is separate.** A feed is fetched once regardless
  of subscriber count. Per-user data lives in `subscriptions`, `folders`, `tags`,
  `entry_user_state`, `user_events`, `smart_folders`.
- **Read state is sparse.** Each subscription has a `read_watermark_entry_id`; entries at or
  below it are read unless an `entry_user_state` exception says otherwise. Never insert one
  row per user per entry. "Mark all read" = move the watermark + clear exceptions.
- **`entries.id` is a monotonically increasing bigint** and is the ordering key for watermarks.
  User-facing/external IDs (users, folders, smart folders) use UUIDv7.

### The five foundational hooks (exist from Phase 1, even before features use them)

1. **Event log** (`user_events`): every user-state mutation (read, unread, star, save,
   move, subscribe, unsubscribe, rule change) is written as an event _in the same
   transaction_ as the state change, with enough payload to compute its inverse. Global undo
   applies a compensating event; it never deletes history. Engagement stats derive from it.
2. **Link graph** (`entry_links`): outbound links are extracted from sanitized content at
   ingest (normalized URL, target registrable domain, anchor text).
3. **Raw payloads + revisions**: raw fetched bodies are stored (object storage, referenced
   from `fetch_log`), and `entry_revisions` records every content change by content hash.
   Processed output is versioned (`sanitizer_version`, `extractor_version`) so it can be
   re-run.
4. **Folder delivery schedules**: `folders.delivery_schedule` (nullable, JSON: timezone +
   times/days) exists from day one. Until Editions ship it is always null and the timeline
   ignores it, but all timeline queries go through one function that will honor it.
5. **Unified query layer**: search bar, smart folders, the API's list endpoints, and (later)
   rules all compile through `packages/query-lang`. No feature builds its own ad-hoc entry
   filtering SQL. Lists name a view (`all`, `starred`, `saved`, `due`, `subscription:<id>`,
   `folder:<id>`, `tag:<id>`, `smart:<id>`; `resolveView()` in core), and every list,
   search, count and mark-read goes through `listEntries` / `searchEntries` /
   `markViewRead` in `@colophon/core` (ADRs 0011, 0012).

### Ingestion

- **Scheduling lives in Postgres.** `feeds.next_fetch_at` + `SELECT … FOR UPDATE SKIP LOCKED`
  in the scheduler claims due feeds and enqueues a BullMQ job with a deterministic `jobId`
  (`fetchJobId()` → `fetch-{feedId}-{claimToken}`; BullMQ reserves `:`) so duplicates are
  impossible.
- **Adaptive intervals**: EWMA of posting gaps, clamped to [15 min, 24 h], plus jitter;
  respect `Cache-Control`, `Retry-After`, `<ttl>`, `sy:updatePeriod` as lower bounds.
- **Per-domain politeness**: token bucket keyed by registrable domain (Public Suffix List),
  with known shared hosts (Substack, Medium, Blogger, WordPress.com, FeedBurner, etc.) given
  their own conservative buckets. If no token is available, re-delay the job; never
  busy-wait. Global and per-domain concurrency caps are config values.
- **Feed health state machine**: `active → degraded → dead` with exponential backoff
  (capped); transitions are recorded and surfaced to subscribers.
- **Every job is idempotent**, has bounded retries with backoff, and lands in a dead-letter
  queue on final failure. Post-processing stages are triggered via an outbox table, not
  fire-and-forget enqueues inside request handlers.
- **Outbox topics** are constants next to their writer, each relayed by the scheduler as
  `outbox-{id}` through a route in `apps/scheduler/src/routes.ts`: `feed.fetched` (fetch
  worker → `process`), `entries.ingested` (ingest → `content`), `entry.extract` (content
  job → `extract`), `import.requested` (OPML upload → `import`). Relays use `relayOutbox` in `@colophon/core` (SKIP LOCKED,
  deterministic job ids), never ad-hoc queries.
- **Parsing (ADR 0009):** `parseFeed` never throws and never expands DTD entities; it
  returns a typed result. Entry identity is `identity_key` (GUID → canonical URL → title +
  date hash), unique per feed. Parser output is stored as `source_*_html` (absolute, not
  sanitized); only sanitized `content_html` ever reaches a client. Ingest goes through
  `ingestFeedDocument` alone (advisory lock, revisions, re-GUID guard). A photo beside the text is
  an `image/*` enclosure, and one named by the article's page is `PAGE_IMAGE_TYPE`; `ENTRY_IMAGE` in core picks an article's picture, and the API signs it.
- **Content pipeline (ADR 0010):** `entries.ingested` → `content` queue (sanitize, trackers,
  link graph, in one transaction via `saveSanitizedEntry`) → `entry.extract` → `extract`
  queue (polite fetch, snapshot, Readability). A rule change to the sanitizer or extractor
  bumps `SANITIZER_VERSION` / `EXTRACTOR_VERSION`; the maintenance sweep (or
  `pnpm content:reprocess`) then redoes stored entries. Entries with `sanitizer_version = 0`
  are never returned to clients.

### Reader domain (ADR 0011)

- **Undo:** every user-state change records events in its transaction; `undoLast` reverses
  the newest not-yet-undone group (24 h, 50 steps) with compensating events. A new kind of
  user-state change must add its event type, its inverse in `services/undo.ts`, and a case
  in the undo property test. Work that should undo as one step (an OPML import) sets
  `CoreContext.eventGroupId`. System work records `source: 'system'`, never offered for undo.
- **Feed discovery** is `createFeedResolver` in `@colophon/feed-normalizer`, given the safe
  fetcher; it returns plain-words results. Lookups have their own per-user limit.
- **Live updates:** publish a `LiveNotice` (`@colophon/contracts`) on `LIVE_CHANNEL`.
  Notices say that something changed, never content or another reader's data; a failed
  publish is logged and never fails the job or request.
- **The catalog** (`packages/contracts/src/catalog.ts`) lists the websites offered by topic; add or
  remove a line there, never reuse an id. The `keep-catalog-ready` job keeps them all fetched
  (`KEEP_CATALOG_READY=false` in CI's Docker stack, which must stay off the internet), and
  `GET /api/catalog` hides any that stop working. A new topic also needs words in `TOPIC_WORDS`
  and a place in `TOPIC_GROUPS`. Following several is one undo (`followMany`,
  ADR 0015).
- **Explore** (ADR 0016) lists what a reader doesn't follow, from the catalog's feeds only. Those
  feeds are _open_: the API passes their ids (`openOffers`) to `getEntry`, `markRead`,
  `setStarred` and the like. Never open any other feed; readers' own may be private links.
- **Opening is not marking read** (ADR 0017): the web sends the action `open`, which also writes
  an `entry.opened` event with source `view`. It changes nothing, so undo skips it. The nightly
  `roll-up-reading` job counts these into `subscription_stats`, which is derived and rebuildable.
- **Saved articles come back:** the days are in `packages/contracts/src/returning.ts`. Every
  change of a return date goes through `setSaved`, `keepSaved` or `openEntries`, and its event
  carries the old date, so undo restores it. The view is `due` (`is:due` in a search).
- New subscriptions start with the feed's newest `BACKFILL_UNREAD` (10) entries unread.

### Search (ADR 0012)

- The search language is documented in `packages/query-lang/GRAMMAR.md`; `parseSearch` and
  `printSearch` must round-trip (property-tested). A new filter needs its AST node, lexer
  and parser case, printer case, validator rule, compiler case, and a GRAMMAR.md row.
- `search_vector` is written only with the cleaned text, in `saveSanitizedEntry` (title A,
  summary B, body C) and `saveExtraction` (body C replaced), using `SEARCH_CONFIGS`. Any
  change to what is indexed bumps `SANITIZER_VERSION` so the sweep refreshes stored entries.
- Lists pass the reader's feeds and starred/saved entries to Postgres as array parameters
  (`loadVisibility`), never as subqueries: that lets the planner combine indexes. Keep it
  that way; `pnpm perf:search` will catch a regression.
- Unread counts read entries past each watermark (an index range), not a feed's history;
  unread-only lists and smart-folder counts start from the reader's unread ids.
- Words held by ≥5% of entries skip the word index (`commonWordsIn`, from `pg_stats`);
  results are identical, only the plan changes.
- App database connections run with `jit=off` (`createDatabase`); don't turn it back on for
  request queries.
- Relative dates need `now`: compile with `{ now: ctx.clock.now() }`, never a real clock.

### Security

- **All outbound HTTP goes through `packages/fetcher`.** No direct `fetch`/`undici` calls
  elsewhere (lint-enforced). The fetcher blocks private/loopback/link-local/metadata IPs,
  re-validates after DNS resolution and on every redirect, caps body size and redirects,
  and enforces connect/read timeouts.
- **XML parsing never resolves external entities or expands DTDs.**
- **All feed/article HTML is sanitized server-side at ingest** with the allowlist in
  `packages/content` (`sanitizeHtml`); the client never renders unsanitized HTML. Tracker
  pixels are stripped and tracking redirects de-cloaked during the same pass. Never widen
  the allowlist without adding XSS fixtures for the new surface (`fixtures/xss`).
- **Images are served through the signed image proxy** (`/api/img/…`, keys in
  `IMAGE_PROXY_KEYS`, first key signs, all verify). Only JPEG, PNG, GIF, WebP and AVIF, typed
  by their bytes (`sniffImageType` in `packages/content`); SVG never. Website icons are found by
  the `find-site-icons` maintenance job and shown through the same proxy.
- **CSP:** web pages get a per-request nonce policy from `apps/web/src/proxy.ts`
  (`buildCsp`); API responses get `default-src 'none'`. No `unsafe-inline`; `unsafe-eval`
  only in development. Embeds are allowed only from the players in `EMBED_ORIGINS`.
- Every API route declares its auth requirement and a Zod schema for input and output.
  Authorization checks scope every query by `user_id`; there is no "admin bypass" in
  shared query helpers.
- Passwords hashed with argon2id. Sessions are httpOnly, Secure, SameSite=Lax cookies.
- **Every `/api` route declares `config: { auth: 'public' | 'user' | 'admin' }`** (startup fails
  otherwise) and Zod `schema` for body/query/response. Use `requireAuth(request)` in `user`
  routes. Never reveal whether an email has an account (ADR 0006). Security tokens come from
  `generateToken()` (OS CSPRNG) and are stored only as `hashToken()` hashes.
- **Ways in** (ADR 0019): a link by email (15 minutes, once), Google, or a password. The first two also
  open accounts, so `passwordHash` can be null: anything that asks for a password needs an emailed link
  as its other way. A password chosen before the address was confirmed is dropped. Links open a page of
  ours that sends the token by POST; mail scanners would use up a plain address.
- Error bodies are `{ error: { code, message, requestId } }`; `requestId` equals the
  server-generated `x-request-id` header.
- The session check and general rate limit run in `preValidation`, before input
  validation: signed-out callers always get 401. Reader request/response shapes live in
  `packages/contracts/src/reader.ts`.

### Running in public (ADR 0018, `docs/server.md`)

- The real server runs `infra/server/compose.yml` through `infra/server/colophon`; its secrets are
  made by `setup.sh` in a git-ignored `.env`. Only Caddy has open ports. A new service gets a
  memory limit, log rotation and no extra rights, and the CI job `server` must still pass.
- **Admins** are made only on the server, never by a route. `auth: 'admin'` answers everybody else 404. Admin screens never show which feeds or articles a person has.
- **Old data goes** in `cleanUp` (nightly). Anything that stores rows forever needs a line there.
  Ingest must ignore what the clean-up deletes (`ignoreBefore`), or it returns as unread.
- **Health checks** live in `apps/worker/src/health/checks.ts`, in plain words. New background work
  whose failure nobody would notice gets a check there.
- What a reader owns belongs in `exportAccount`; what we store or share belongs on `/privacy`.

### Quotas and abuse limits

- Enforced in `packages/rate-limit`, configured in `packages/config`, never hard-coded.
  Core services read quotas from `CoreContext.limits` and throw `QuotaExceeded` (from
  `@colophon/contracts`) via `assertWithinQuota`. Sliding windows for request limits,
  token buckets for burst-plus-steady-rate limits (fetch politeness).
- Defaults (tunable): max subscriptions per user, OPML import size/entry cap, API requests
  per minute per user and per IP, signup throttling per IP, AI tokens/requests per user per
  month. Quota exhaustion returns a typed error with a user-readable message.

### AI

- The core reader must be fully functional with AI disabled.
- All model calls go through `packages/ai` (`AiProvider` interface: hosted APIs and Ollama).
  Every call records usage (user, feature, tokens, cost estimate) before returning, and
  checks quota before calling.
- AI output that states facts about articles must cite the source entry IDs.

---

## 6. Code conventions

- `strict: true`, `noUncheckedIndexedAccess: true`. No `any` (use `unknown` + narrowing).
  No non-null assertions except in tests.
- Validate every boundary with Zod: HTTP input, env vars, job payloads, AI responses,
  third-party data. Internal code trusts typed values.
- **Errors:** expected failures (network errors, 304, parse errors, quota exceeded) are
  modeled as typed results or typed error classes with a `code`; don't throw raw strings.
  Fetch failures are classified (`dns`, `timeout`, `tls`, `network`, `http_4xx`, `http_5xx`,
  `rate_limited`, `parse`, `too_large`, `blocked_ssrf`, `invalid_url`).
- **Fetcher tests** reach the local fixture server only through `allowFixtureServer` and
  `fakeResolver` from `@colophon/fetcher/testing` (lint forbids it in production code); the
  production policy itself is never loosened.
- **Time:** never call `Date.now()`/`new Date()` in domain logic; inject a `Clock`.
  Store all timestamps as `timestamptz` in UTC. User timezones apply only at edges
  (Editions, UI).
- **Randomness** (jitter, IDs) is injectable for deterministic tests.
- Functions in `core` are pure where possible; I/O is passed in via small interfaces.
- **Only `@colophon/core` services change user state**, each in one transaction that also
  calls `recordEvents`. `@colophon/db` holds schema and client only, no business rules
  (ADR 0005). Other users' records yield `DomainError('not_found')`.
- Naming: `camelCase` for TS, `snake_case` for DB columns/tables, kebab-case file names.
  Queue names, job names, and job payload schemas are constants in one place
  (`packages/contracts/src/queues.ts`).
- Logs are structured (pino) and include `feedId`, `userId`, `jobId`, `domain` where
  relevant. Never log secrets, cookies, full article bodies, or raw AI prompts with user
  content.
- Comments explain _why_, not _what_. Public package exports have TSDoc.

### Database

- Schema changes only via drizzle-kit migrations; review generated SQL; never edit a
  migration that has been applied anywhere. Destructive changes use expand → migrate →
  contract across releases.
- Every foreign key and every column used in a hot `WHERE`/`ORDER BY` is indexed; add a
  comment in the schema explaining non-obvious indexes.
- Large append-only tables (`entries`, `user_events`, `fetch_log`) are designed for
  time-based partitioning; retention jobs never delete starred/saved/highlighted entries.
- No raw SQL string concatenation. The query-lang compiler emits parameterized SQL only.

### Frontend

- Keyboard-first: every action reachable by a shortcut and the command palette; shortcuts
  are registered in one registry that also generates the help overlay.
- Server state via TanStack Query; optimistic updates for read/star/save with rollback.
  Undo in the UI calls the server undo endpoint, never local-only reversal.
- Requests go through `api()` in `apps/web/src/lib/api.ts` (every failure is an `ApiError`).
  A 401 while loading leads to sign-in; forms show their own errors.
- `/` is the front page (`app/front.tsx`) without a session and the reader with one. Only the reader
  carries `x-colophon-reader`, and only that is kept for offline use.
- **No `style={…}` in server-rendered markup:** the CSP refuses style attributes. Use classes
  and data attributes; setting styles from script after loading is fine.
- Forms are `method="post"`, so a password can't reach the address bar before scripts load.
- How the app looks (theme, text size…) is saved in `users.preferences`, with a copy in the
  `colophon_look` cookie so the server draws the first page right. Shapes: `contracts/account.ts`.
- Where the reader is (view, search, open article) lives in the address, through `usePlace()`
  (`reader/place.ts`), never `useSearchParams` directly: that updates too late for typing.
- Keys, menus, the command menu and the shortcut list all come from one registry in
  `reader/reader.tsx`. A new action is added there, once.
- A list never changes under the reader: new articles are offered, and what was just read stays
  until they leave. "Caught up" is only said when nothing in the view is unread.
- `public/sw.js` keeps recent articles for offline reading in a box that is emptied on sign-out,
  sign-in, account deletion and any 401. A new personal `/api` answer kept there must go in that
  same box (ADR 0014).
- Lists are virtualized. Accessibility: semantic HTML, focus management, visible focus,
  respects reduced motion.

### UI & design (strict)

Plain and minimal, in the manner of Feedly: the articles are the interface. The owner chose this
on 2026-12-23 after rejecting a cream-and-serif look ("too AI-looking"), a newspaper look and
bolder colours. When in doubt, remove decoration rather than add it.

**Palette**

- White paper and near-black ink; dark mode is a neutral near-black. It starts light on every device;
  dark, or following the device, is the reader's choice (owner decision, 2026-12-28). Greys for secondary text,
  hairlines and hover surfaces.
- Exactly **one accent colour, green**, for the primary action in a view, focus rings, the open
  place in the sidebar and the wordmark. Any other colour comes from the articles' own photos
  and the websites' own icons.
- Both themes meet WCAG AA contrast for text and essential UI.

**Typography**

- **Inter** everywhere, served from our own site (`@fontsource-variable/*`), never from Google.
  Source Serif 4 only when a reader picks the "Bookish" article font.
- Article body: ~17–20px, line-height ~1.6–1.7, max width **~65ch**.
- All counts, dates, durations, and reading times use tabular numbers
  (`font-variant-numeric: tabular-nums`).
- A small, fixed type scale (≈6 steps); no ad-hoc font sizes.

**Layout & craft**

- Two columns: feeds on the left, and one list or one article in the same place on the right.
  On phones the feeds are a drawer.
- A list row is a bold title, the website's icon, name and time, two grey lines of summary, and
  a picture on the right: the article's photo, else a tile with the website's icon.
- 1px hairline borders and dividers instead of boxy cards. Radius ≤ 6px. Shadows only for
  floating layers (menus, command palette, toasts), and kept faint.
- Generous whitespace in the reading view; denser but calm lists (comfortable/compact
  density toggle).
- Progressive disclosure: secondary actions appear on hover/focus or in the command palette,
  not as permanent button rows.
- Crisp keyboard navigation everywhere (`j`/`k`, `s`, `m`, `/`, `u`, `?` for help), with a
  visible, precise selection state that never jumps or flickers.
- One icon set at one stroke weight; icons support labels, they don't replace them
  where meaning is ambiguous.
- Motion is functional only: ≤150ms, ease-out, no bounces; disabled under
  `prefers-reduced-motion`.

**Signature details**

- **Unread is typographic, not dots.** Unread titles in full ink, read titles in muted ink, and
  said in words for screen readers. Never rely on colour alone.
- **Folders open and close** in the sidebar, remembered on this device.
- **Website icons** are shown in their own colours, or as the first letter of the name.
- **A designed "You're done" moment: the shelf.** The end of a folder, edition, or session says
  "That's it, you've caught up with everything" (or the folder's name) over a shelf of what the
  reader opened today, never a blank list and never confetti. One book per article, thicker
  for longer reads; above 10, the 7 longest are books and the rest lie in a pile (drawn up to
  40 sheets) that opens the full list. With 0–2 articles, only the sentence. "Mark all as
  read" never puts anything on the shelf. The books are white and greens (`--book-*`, owner decision,
  2026-12-28).
- **Wordmark:** the stamp (a block with a "C") beside the name; the stamp alone is the app and
  browser-tab icon (`apps/web/src/components/wordmark.tsx`).
- **Focus mode (`f`).** One key hides the sidebar, leaving the article centered at
  reading width; the same key returns.
- **Reader preferences.** Article text size, line width, and serif/sans for article body,
  persisted per user. Defaults follow the typography rules above.
- **Editorial polish.** `text-wrap: balance` on headlines (`pretty` on body), typographic
  quotes and dashes, images slightly dimmed in dark
  mode, and a hairline reading-progress indicator in the article view.
- **Shortcut hints in menus.** Every menu item and command-palette entry shows its key
  binding, Linear-style, so shortcuts are learned in passing.

**Clarity (never confusing like crowded readers)**

- **Words over icons.** Every control has a visible label, or a tooltip naming what it does
  when space is tight. No unlabeled mystery icons.
- **Few things on screen.** Each view shows only its 3–4 most common actions; everything else
  lives in one "More" menu and the command palette.
- **A gentle first visit.** New users get a short, skippable guide to the essentials (moving
  through the list, starring, adding a feed) rather than documentation.
- **Search opens with four photo cards** that run a ready-made search; the search language is shown
  second, beside plain words.
- **Helpful empty states.** An empty view says what to do next, never a blank area. Nobody needs to
  know an address to start: with no feeds, the first screen offers websites by topic.
- **Adding feeds** is a page, not a box: one search (topic, website or link), four topics with a
  photo from their latest articles, the rest as small cards in named groups, and ticks that follow all at once.
- **Plain words.** Use everyday terms (folder, saved, starred); avoid invented jargon.
- **Confusion test.** Before Phase 8 is done, someone new uses the app without instructions;
  anything that makes them hesitate is fixed.

**Never**

- Purple/blue gradients, glassmorphism, glows, or heavy drop shadows.
- Card grids for content lists (the topics for adding feeds are the one exception), oversized rounded "pill everything" controls, or default
  component-library styling left untouched.
- Emoji or decorative illustrations in app chrome; marketing-style hero layouts inside
  the app (the front page, outside it, is the one place that explains Colophon).
- Raw hex values or arbitrary spacing in components—use the design tokens.

**Implementation**

- All colors, type, spacing, radii, and motion live as design tokens (CSS variables) in one
  place (`apps/web/src/styles/tokens.css`), with light and dark values. Components only
  reference tokens.
- Every UI change includes light- and dark-mode screenshots in its summary.

**Process**

- A change to the overall look goes to the owner as screenshots, in both themes, before it is built.

---

## 7. Testing standards

| Level         | Tool                                      | What                                                                                                                          |
| ------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Unit          | Vitest                                    | Pure logic: normalizer, query parser/compiler, scheduler math, sanitizer rules, undo inverses                                 |
| Property      | fast-check                                | Normalizer never throws on arbitrary input; query parse→print→parse round-trips; watermark + exceptions read-state invariants |
| Golden        | Vitest snapshots                          | `fixtures/feeds/*` → canonical JSON. Every bug from a real feed adds a fixture first                                          |
| Integration   | Vitest + Testcontainers                   | Real Postgres + Redis: migrations, repositories, queue flows, SKIP LOCKED claiming, rate limits                               |
| HTTP behavior | Local fixture server (`packages/testing`) | 200/304/301/302/308/410/429+Retry-After/5xx, slow bodies, oversized bodies, bad encodings, redirect-to-private-IP             |
| API           | Fastify `inject`                          | Auth, validation, authorization scoping (user A can never read user B's data), quotas                                         |
| E2E           | Playwright                                | Critical flows: sign up, subscribe, read with keyboard, undo, OPML import/export, smart folder                                |
| Load          | k6 or autocannon + synthetic feed farm    | Phase-gated: 25k feeds scheduled without missed deadlines; search p95 on 5M articles (`pnpm perf:search`); API p95 targets    |

Rules:

- No test hits the public internet. Ever.
- Tests use the injected `Clock`; no real sleeps. Scheduler tests advance fake time.
- Every bug fix starts with a failing test.
- Coverage floor: 90% lines for `feed-normalizer`, `query-lang`, `content`, `fetcher`,
  `rate-limit`, and `core`; 75% elsewhere. Coverage is a floor, not a goal—test behavior.
- Security-relevant code (SSRF guard, sanitizer, authz scoping) has explicit negative tests.
- Tests are deterministic and parallel-safe (unique schemas/DBs per worker).

---

## 8. Commands

Update this section whenever commands change.

```
pnpm install             # dependencies + git hooks (lefthook)
pnpm dev                 # compose deps (pg, redis, seaweedfs, caddy :8080) + apps in watch mode
pnpm check               # typecheck + lint + format check + all tests (must pass before commit)
pnpm ci:local            # GitHub's checks in Docker on this computer (--full: farm and 5M search too; --clean)
pnpm test                # all Vitest suites (integration: Docker or DATABASE_URL/REDIS_URL)
pnpm test:unit           # unit tests only (SKIP_INTEGRATION=1)
pnpm test:e2e            # browser tests: builds the website, then drives it in Chrome (~1 min)
pnpm build               # production builds
pnpm stack:up / down     # full stack from Dockerfiles behind Caddy on :8080
pnpm infra:up / down     # dev dependencies only
pnpm fixtures:serve      # local feed fixture server on :4010
pnpm db:generate         # drizzle-kit: new migration from schema changes (review the SQL!)
pnpm db:migrate          # apply migrations to DATABASE_URL (.env)
pnpm db:seed             # sample user, folder, feeds, entries (idempotent)
pnpm db:studio           # browse the database in a web UI
pnpm farm                # 25k simulated feeds × 24 h, fetch + parse + ingest (Phase 3/4 exit, ~25 min)
pnpm content:reprocess   # queue re-sanitizing now (--feed <id>, --all); the sweep does it every 10 min
pnpm perf:load           # how many readers at once (LOAD_DATABASE_URL = a database kept by PERF_KEEP=1 pnpm perf:search)
pnpm perf:search         # 5M-article search/list/count speed test (Phase 7 exit, ~25 min; PERF_KEEP=1 keeps the db; CI fails on database work, not time)
```

Local email: Mailpit catches everything the app sends; open http://localhost:8025.

**CI** is `.github/workflows/ci.yml`; `tooling/ci/inside.sh` runs the same list for `pnpm ci:local`,
in a container with a Docker of its own, on a fresh copy of the last commit. Change one, change the
other. Checks of the two Docker stacks are shared: `tooling/ci/stack.sh` and `server.sh`.

**Browser tests** (`apps/web/e2e/*.e2e.ts`) run the real API on a throwaway database behind one
address (`apps/api/src/testing/e2e-server.ts`), with email kept in memory. They need the same
services as integration tests, and fail on any script error or CSP violation. Without
Playwright's own browser, set `PLAYWRIGHT_CHROME_PATH` to an installed Chrome.

**Database changes:** edit `packages/db/src/schema/*`, run `pnpm db:generate`, review the
SQL, then update the schema snapshot (`pnpm --filter @colophon/db test -- -u`) and review
its diff. Partitioned tables are hand-written SQL (ADR 0005). Database-backed tests get a
migrated, isolated database from `startMigratedDatabase()` in `@colophon/db/testing`.

**Feed corpus:** `fixtures/feeds/**` is parsed into golden JSON under
`fixtures/feeds/__golden__/`. After an intended parser change, regenerate with
`pnpm --filter @colophon/feed-normalizer test -- -u corpus` and review every diff. Every bug
from a real feed adds a fixture first; third-party files keep their licences
(`fixtures/feeds/third-party/README.md`).

**OPML corpus:** `fixtures/opml/*` copy the quirks of real exports (Feedly, Inoreader,
NetNewsWire, podcast apps, a messy file); a parser bug from a real file adds a fixture first.

**XSS corpus:** `fixtures/xss/third-party/vectors.json` (DOMPurify + OWASP, CC BY-SA 4.0)
runs in `packages/content/src/xss.test.ts`; feed-specific vectors live in that test file.
Article page fixtures for extraction are in `fixtures/articles` (placeholder text).

**Integration tests** are named `*.int.test.ts` and wrapped in `describeIntegration` from
`@colophon/testing`. They use Testcontainers when Docker is available, or `DATABASE_URL` /
`REDIS_URL` when set (each test gets its own database or key prefix), and S3-compatible
storage from `S3_TEST_ENDPOINT` (never `S3_ENDPOINT`) or a SeaweedFS container, with a
unique bucket per call. Without either they fail with instructions; they are skipped only
when `SKIP_INTEGRATION=1` is set explicitly.

---

## 9. Definition of done (every PR)

- [ ] Scope matches the current roadmap phase.
- [ ] `pnpm check` green; new behavior covered by tests at the right level.
- [ ] Migrations reviewed; no edits to applied migrations.
- [ ] No new direct outbound HTTP, unsanitized HTML paths, or unscoped user queries.
- [ ] Metrics/logs added for new background work.
- [ ] Docs updated: CLAUDE.md (conventions), ADR (decisions), ROADMAP.md (phase status).
- [ ] Plain-English summary delivered: what was built, how it connects, how to verify (§2.8).
- [ ] UI changes: follow the UI & design rules, use tokens only, light + dark screenshots attached.
- [ ] Committed with a Conventional Commit message; no secrets, no failing tests.
