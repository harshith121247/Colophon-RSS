# ADR 0018: Running in public

**Status:** accepted (2026-12-24); the plan and the four new `users` columns were approved by the
owner, who wants it free of cost at first.

## Context

Phase 10 puts Colophon on one free server (2 Arm cores, 12 GB) for strangers to use. It must
survive a broken disk, a full mailbox and a misbehaving account without somebody watching it.

## Decision

### Admins and limits

- `users.is_admin` is set only on the server (`colophon admin <email>`), by no route. Routes say
  `auth: 'admin'`; everybody else gets 404, not 403. Every change is logged with who made it.
- An admin sees an account's email, dates and number of feeds, never which feeds or articles.
- Blocking (`disabled_at`) ends all sessions and is checked where sessions are made, so no way in
  is forgotten. Only someone who knows the password is told. Admins can't be blocked.
- `max_subscriptions` and `ai_tokens_per_month` on a user win over the usual limits.
- Two limits protect the free services: `MAX_ACCOUNTS` stops sign-ups, and `LIMIT_EMAILS_PER_DAY`
  (450) stays under Gmail's 500.

### Cleaning up (nightly, `cleanUp`)

- Articles go after 180 days, unless starred, saved or tagged by anyone. Every feed keeps its
  newest 30, and articles without a real date stay.
- Ingest must know the same limit (`ignoreBefore`): a feed listing its whole archive would
  otherwise bring deleted articles back as unread every hour.
- Fetch history goes after 30 days and events after 400, by dropping monthly partitions. Accounts
  never confirmed go after 7 days, finished outbox notes and dead links after 7 more.

### Noticing trouble

- No Prometheus or Grafana: another gigabyte of memory to answer questions nobody asks daily.
  `/metrics` stays for whoever wants it. The worker checks seven things every 5 minutes; the admin
  page shows them, and an email goes out when one is wrong twice in a row, then daily, then when
  it is over.
- A server that is off can't send email, so `GET /api/status` answers 200 or 503 for an outside
  watcher. It is 503 too when the last check is older than 20 minutes.

### Backups

- A nightly `pg_dump`, not continuous archiving: at worst a day is lost, for far less to
  understand and break. The public half of an `age` key encrypts on the server; the private half
  is shown once at setup and kept by the owner, so a break-in doesn't open old backups.
- Each dump is checked to be complete, and on Sundays restored into a scratch database. A restore
  goes into a new database first and swaps names at the end.
- They must go to another company's storage: with the same provider, one closed account would take
  both. A backup that is only on the server counts as trouble.
- Pictures and raw downloads aren't backed up; they can be fetched again.

### Sources

- **Reddit is out.** It ended its feeds on 13 November 2026, without a replacement.
- **Google News stays, while Colophon is free and without advertising:** its terms allow personal,
  non-commercial use. It must go before Colophon ever earns money.

## Consequences

- One server means a few minutes of downtime for updates, and hours if the provider fails.
- Load test on a machine of the same size with 1.5 million articles: 300 people reading at the
  same moment, each doing something every 6 seconds, got 95% of answers within 40 ms. At 500 it
  became slow (seconds). `MAX_ACCOUNTS` is 300, so even everybody at once is fine; real use is a
  tenth of that, and the number can go up when the admin page shows room.
