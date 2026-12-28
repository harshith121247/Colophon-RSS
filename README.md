# Colophon

**Read what you love. Then be done.** Colophon collects new articles from the websites you follow on
one calm page, and tells you when you've read them all. The name comes from the note at the end of a
printed book: the last thing you read.

**Try it: [colophonreader.app](https://colophonreader.app)** (free, no ads)

![Articles from the websites you follow, on a computer](apps/web/public/front/list.webp)

- **It has an end.** The last article leads to a small shelf with what you read today.
- **Pick topics, not addresses.** Follow good websites by topic, or paste any site or feed.
- **Just the article.** Clean text, trackers removed, pictures served through our own proxy.
- **Undo** for whatever you change in your library, a full search language, smart folders, OPML import and export.
- **Works by keyboard**, on phones, offline, in light and dark.
- **Yours to take.** Download everything or delete the account at any time.

It is a TypeScript monorepo: Next.js, Fastify, BullMQ workers, PostgreSQL and Redis, on one server
with Docker Compose. Tested with 25,000 simulated feeds and 5 million articles.

[`CLAUDE.md`](CLAUDE.md) describes the architecture and conventions, [`ROADMAP.md`](ROADMAP.md) the
plan, [`docs/adr`](docs/adr) why things are as they are, and [`docs/server.md`](docs/server.md) how to
run your own.

## Prerequisites (macOS)

| Tool           | Why                                       | Install                                                       |
| -------------- | ----------------------------------------- | ------------------------------------------------------------- |
| Node.js 26 LTS | runtime (22.22+ and 24 also work locally) | [nodejs.org](https://nodejs.org) or `brew install node`       |
| pnpm 12        | package manager                           | `npm install -g pnpm@12.29.0`                                 |
| gitleaks       | secret scan required by the commit hook   | `brew install gitleaks`                                       |
| Docker Desktop | Postgres/Redis for `pnpm dev`, full stack | [docker.com](https://www.docker.com/products/docker-desktop/) |

Docker is optional until you want to run the app or the integration tests locally; CI runs
both on every push.

## Getting started

```sh
pnpm install          # installs dependencies and the git hooks
cp .env.example .env  # local settings (never commit .env)
pnpm test:unit        # unit tests, no Docker needed
```

With Docker running:

```sh
pnpm check            # typecheck + lint + format + all tests (Testcontainers)
pnpm dev              # Postgres, Redis, SeaweedFS, Caddy + all apps in watch mode
open http://localhost:8080/api/health
pnpm stack:up         # or: the full production-like stack from Docker images
```

## Try signing up locally

With `pnpm dev` running (after `pnpm db:migrate` once):

```sh
curl -X POST http://localhost:8080/api/auth/signup -H 'content-type: application/json' \
  -d '{"email":"me@example.test","password":"correct horse battery"}'
```

Open the fake inbox at http://localhost:8025, click **Confirm my email**, and you are signed
in. The same works on the full Docker stack (`pnpm stack:up`).

## Watch feeds being fetched

The full stack (`pnpm stack:up`) runs the scheduler and worker. You can also
add a feed by hand and watch it get fetched:

```sh
docker compose -f infra/docker/compose.yml exec postgres psql -U colophon -d colophon \
  -c "INSERT INTO feeds (url, next_fetch_at) VALUES ('https://example.com/feed.xml', now())"
docker compose -f infra/docker/compose.yml exec postgres psql -U colophon -d colophon \
  -c "SELECT result, status_code, error_class, fetched_at FROM fetch_log ORDER BY fetched_at DESC"
```

Once a feed is fetched, its articles appear (Phase 4):

```sh
docker compose -f infra/docker/compose.yml exec postgres psql -U colophon -d colophon \
  -c "SELECT id, title, published_at FROM entries ORDER BY id DESC LIMIT 10"
```

Metrics: worker on http://localhost:9101/metrics, scheduler on http://localhost:9102/metrics
(`colophon_fetches_total`, `colophon_scheduler_lag_seconds`, `colophon_fetch_throttled_total`,
`colophon_parses_total`, `colophon_entries_ingested_total`, `colophon_outbox_backlog`).

## Commands

| Command               | What it does                                                            |
| --------------------- | ----------------------------------------------------------------------- |
| `pnpm dev`            | start dev dependencies in Docker, then all apps in watch mode           |
| `pnpm check`          | typecheck, lint, format check, all tests — must pass to commit          |
| `pnpm test`           | all tests (integration tests need Docker or `DATABASE_URL`/`REDIS_URL`) |
| `pnpm test:unit`      | unit tests only (`SKIP_INTEGRATION=1`)                                  |
| `pnpm ci:local`       | everything GitHub checks, in Docker on your computer (30–60 min)        |
| `pnpm test:e2e`       | browser tests in Chrome                                                 |
| `pnpm perf:load`      | how many people can read at once (needs a library, see `CLAUDE.md`)     |
| `pnpm build`          | production builds of all apps                                           |
| `pnpm stack:up/down`  | full stack from Dockerfiles behind Caddy on :8080                       |
| `pnpm infra:up/down`  | dev dependencies only                                                   |
| `pnpm fixtures:serve` | local feed fixture server on :4010                                      |
| `pnpm db:migrate`     | apply database migrations (uses `DATABASE_URL` from `.env`)             |
| `pnpm db:seed`        | load sample data (demo@colophon.test, feeds, entries)                   |
| `pnpm db:studio`      | browse the database in your browser                                     |

## Layout

```
apps/       web (Next.js), api (Fastify), worker (BullMQ), scheduler
packages/   shared libraries (config, observability, testing, contracts, …)
tooling/    build script and lint-rule tests
infra/      Dockerfiles, Compose files, Caddyfile, Postgres init
docs/adr/   architecture decision records
```

## Cleaned articles (Phase 5)

Every article is cleaned before it can be shown: unsafe code removed, tracking pixels and
link tags stripped, short links unwrapped, images routed through our own proxy, and the
whole article fetched when a feed only sends a teaser. With the stack running, after a feed
has been fetched:

```sh
docker compose -f infra/docker/compose.yml exec postgres psql -U colophon -d colophon \
  -c "SELECT id, sanitizer_version, word_count, removal_report, extraction_status FROM entries ORDER BY id DESC LIMIT 5"
```

A `sanitizer_version` above 0 means cleaned (2 is current: it also fills search);
`removal_report` says what was removed. To clean
everything again now (normally the worker does it by itself after a sanitizer upgrade):
`pnpm content:reprocess`.

## Reading from the API (Phase 6)

Everything a reader does works through the API: follow feeds (paste a site or a feed
address), folders and tags, read/star/save, mark all read, undo, OPML import and export,
and a live stream of updates. With the stack running and a signed-in session cookie in
`$COOKIE` (sign up as above, then copy `colophon_session` from your browser):

```sh
H=(-H "cookie: colophon_session=$COOKIE" -H "origin: http://localhost:8080")
curl -s "${H[@]}" -X POST http://localhost:8080/api/opml/import \
  -H 'content-type: text/x-opml' --data-binary @fixtures/opml/feedly.opml   # → an import id
curl -s "${H[@]}" http://localhost:8080/api/opml/imports/latest              # progress
curl -s "${H[@]}" http://localhost:8080/api/subscriptions                    # your feeds
curl -s "${H[@]}" 'http://localhost:8080/api/entries?view=all&state=unread'  # articles
curl -s "${H[@]}" -X POST http://localhost:8080/api/undo \
  -H 'content-type: application/json' -d '{}'                                # undo the import
curl -sN "${H[@]}" http://localhost:8080/api/events/stream                   # live updates
```

The fixture feeds are placeholders, so they won't fetch anything; import your own OPML
export to see real articles arrive.

## The website (Phase 8)

Run `pnpm dev`, open http://localhost:8080, create an account, and open the confirmation email
at http://localhost:8025. Pick websites by topic, search for any word, or import an OPML
file from another reader. **Explore** shows new articles from websites you don't follow yet. Press `?` for the keyboard shortcuts.

Offline reading and installing work in the built version only (`pnpm stack:up`), not in `pnpm dev`.

## Search and smart folders (Phase 7)

Type searches like `rust async`, `"type safety" folder:Tech after:7d -is:read` or
`title:release sort:relevant` (the full language is in
[packages/query-lang/GRAMMAR.md](packages/query-lang/GRAMMAR.md)). With a signed-in cookie
as in the section above:

```sh
curl -s "${H[@]}" 'http://localhost:8080/api/entries?q=rust+-go'                     # search
curl -s "${H[@]}" 'http://localhost:8080/api/query/check?q=foldr:Tech'               # "Did you mean folder:?"
curl -s "${H[@]}" -X POST http://localhost:8080/api/smart-folders \
  -H 'content-type: application/json' -d '{"name":"Rust","query":"rust is:unread"}'  # save it
curl -s "${H[@]}" http://localhost:8080/api/counts                                    # includes "smart"
```

`pnpm perf:search` builds a 5,000,000-article library and checks the speed targets (about
25 minutes; it runs in CI on main and phase branches).

## Credits

The feed test corpus includes sample feeds from
[feedparser](https://github.com/kurtmckee/feedparser) (BSD 2-Clause) and
[gofeed](https://github.com/mmcdole/gofeed) (MIT); their licences are kept alongside them in
`fixtures/feeds/third-party/`. The sanitizer's attack corpus combines test cases from
[DOMPurify](https://github.com/cure53/DOMPurify) (Cure53) and the
[OWASP Cheat Sheet Series](https://github.com/OWASP/CheatSheetSeries), both CC BY-SA 4.0,
kept with their licence in `fixtures/xss/third-party/`.

## Licence

[GNU Affero General Public License v3.0](LICENSE). You may use, change and share Colophon. If you run
a changed version for others, for example as a website, you must offer them its source code under the
same licence. Test files from other projects keep their own licences (see Credits).

Found a security problem? Please write to the address on
[colophonreader.app/privacy](https://colophonreader.app/privacy) rather than opening an issue.
