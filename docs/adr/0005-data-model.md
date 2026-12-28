# 0005 — Data model: IDs, sparse read state, event log, partitioning

- **Status:** accepted
- **Date:** 2026-12-19
- **Phase:** 1

## Context

Phase 1 defines the v1 schema (23 tables) and the rules every later feature builds on:
how records are identified, how read state stays cheap for hundreds of users and millions
of entries, how every change becomes undoable, and how the fastest-growing tables stay
manageable on a single VPS.

## Decision

**Identifiers**

- `feeds.id` and `entries.id` are `bigint` identities. `entries.id` increases
  monotonically and is the ordering key for read watermarks.
- User-facing records (users, folders, subscriptions, tags, smart folders, tokens) use
  **UUIDv7**, generated in the app from the injected `Clock` and `Random`
  (`createIdGenerator` in `@colophon/contracts`), not with Postgres 18's `uuidv7()`. Tests
  stay deterministic and older Postgres versions work in development.

**Sparse read state** (`core/src/read-state.ts`)

- Each subscription stores `read_watermark_entry_id`. Exceptions in
  `entry_user_state.read_override` say "unread below the watermark" (`false`) or "read
  above it" (`true`). Redundant exceptions are never stored; rows with no state are deleted.
- Mark-all-read up to entry `N` moves the watermark to `max(watermark, N)` and clears
  exceptions **at or below `N`** only. Clearing up to the new watermark was wrong: the
  property test found that it dropped an "unread" exception outside the marked range.
- SQL queries (`getEntryStates`, `countUnread`) must agree with these functions. A
  fast-check test over random action sequences checks both the pure model and the
  database queries against a one-row-per-entry model.

**Event log and where business rules live**

- `@colophon/db` holds schema, migrations, and the client: no business rules.
- `@colophon/core` services are the only code that changes user state. Each runs in one
  transaction and calls `recordEvents` before committing, so a change and its event
  succeed or fail together. Payloads carry "before" values so undo (Phase 6) can append
  compensating events. One user action is one event group (`group_id`).
- No-op actions write no event. Bulk actions are all-or-nothing.
- Records belonging to another user produce `not_found`, never `forbidden`, so existence
  is not revealed.

**Partitioning**

- `user_events` and `fetch_log` are range-partitioned by month from day one, created by a
  hand-written migration (drizzle-kit cannot create partitioned tables) and declared for
  querying in `schema/partitioned.ts`. `ensure_monthly_partitions(table, months_ahead)`
  creates future months; a `DEFAULT` partition means an insert never fails. Old months are
  dropped instantly for retention.
- `entries` is **not** partitioned in v1: it has inbound foreign keys, and partitioning
  would force the partition key into every reference. Retention plus the indexes are
  enough at v1 scale; Phase 10 revisits with real numbers.

**Owner decisions** (2026-12-19)

- Account deletion is **immediate** (cascade), with no grace period.
- Unsaved, unstarred entries are kept for **90 days** (enforced from Phase 10). Starred,
  saved, and highlighted entries are kept forever.

## Consequences

- Read-state writes and storage scale with the number of exceptions, not entries.
- New subscriptions start with the watermark at 0 (all backlog unread); Phase 6 decides
  how much backlog a new subscriber sees.
- `schema/partitioned.ts` and `0001_partitioned_tables.sql` must be changed together; the
  schema snapshot test fails if they drift.
- Before any app runs migrations in production (Phase 10), the migrations folder must be
  shipped in the image, since bundled apps cannot resolve it relative to the source.
