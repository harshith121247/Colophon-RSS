# 0006 — Authentication, sessions, and abuse limits

- **Status:** accepted
- **Date:** 2026-12-19
- **Phase:** 2

## Context

Colophon is a free, public, multi-user app. It needs sign-up and sign-in that resist the
usual attacks (credential stuffing, account enumeration, session fixation, CSRF, inbox
flooding, sign-up spam) without third-party auth services, and it must work on one VPS.

## Decision

**Accounts**

- Email + password. **Email must be verified before signing in** (owner decision,
  2026-12-19), which blocks most fake sign-ups.
- Passwords: argon2id via `@node-rs/argon2` at the OWASP minimum (19 MiB, t=2, p=1).
  10–256 characters, common and repetitive passwords refused, no composition rules (NIST
  SP 800-63B).
- Account deletion is immediate and requires the password (ADR 0005).

**Tokens and sessions**

- Session, verification, and reset tokens are 256-bit secrets from the OS CSPRNG (not the
  injectable `Random`, so they can never be predictable), stored only as SHA-256 hashes.
- Verification links last 24 h, reset links 1 h; both are single-use, and issuing a new one
  invalidates older unused ones. A rejected new password does not consume a reset token.
- Sessions are database rows (`sessions.id` = token hash) behind an httpOnly,
  Secure, SameSite=Lax cookie. 30-day lifetime, extended once less than half remains, so
  active readers stay signed in and idle sessions lapse. Every sign-in creates a new session
  and ends the one from any existing cookie (no session fixation). A password reset ends all
  sessions.
- Auth records are security state, not reading state, so they write no user events.

**Not revealing who has an account**

- Sign-up always answers "check your inbox". If the email is taken, its owner gets an
  "you already have an account" email instead.
- "Forgot password" and "resend verification" always answer the same way.
- Sign-in with an unknown email runs a dummy argon2 verification, so wrong-email and
  wrong-password cost the same time and return the same error. "Email not verified" is
  shown only after the correct password.

**Request security**

- Every `/api` route declares `config.auth` (`public` | `user`); registering one without it
  throws at startup.
- CSRF: on state-changing requests, a mismatched `Origin` (or `Referer`) is refused. A
  request with no origin is allowed only if it carries no session cookie (scripts can sign
  up; a browser can't be tricked into using its cookie).
- Inputs and outputs are validated with Zod through a small custom compiler (no
  `fastify-type-provider-zod`, which would have added Swagger/OpenAPI dependencies).
  Responses are parsed through their schema, so undeclared fields such as password hashes
  cannot leak.

**Abuse limits** (`@colophon/rate-limit`, values in `@colophon/config`)

- Sliding-window counters, evaluated atomically in a Redis Lua script with the caller's
  clock. Blocked requests are not counted; `Retry-After` is exact. Keys are SHA-256 hashed,
  so emails and IPs are never stored readable in Redis.
- Defaults: sign-up 5/h per IP; sign-in 20/15 min per IP and 10/15 min per email; emails to
  one address 3/h; general API 300/min per user (per IP when signed out); health checks
  exempt.
- Token buckets (`createTokenBuckets`) for limits that should allow short bursts at a
  steady average rate, chiefly per-domain fetch politeness in Phase 3: a refused take
  returns the exact wait, so the caller re-delays a job instead of busy-waiting.
- Quotas use `assertWithinQuota` → `QuotaExceeded` (HTTP 429, user-readable message). Both
  live in `@colophon/contracts` so core services can enforce quotas without depending on
  Redis code. Core receives limits through `CoreContext.limits`; the API fills them from
  config. The subscription cap locks the user's row while counting, so concurrent
  subscribes cannot overshoot it. The OPML and AI quotas are configured now and enforced
  by those features (Phases 6 and 11).
- Observable: `colophon_rate_limit_decisions_total{rule,outcome}` and
  `colophon_quota_rejections_total{quota}` on the API's `/metrics`.

**Errors and tracing**

- Every response carries a server-generated `x-request-id` (client-supplied IDs are
  ignored), and every error body includes the same `requestId`, matching the server log.

**Email**

- A `Mailer` interface with `MemoryMailer` (tests) and `SmtpMailer` (nodemailer). Mailpit
  catches mail in development and in the local Docker stack. Delivery failures are logged,
  never fail the request; users can ask again. A `BotCheck` hook (allow-all) is ready for a
  provider such as Cloudflare Turnstile.

## Consequences

- Verification-before-sign-in adds one step for real users.
- The password-reset email links to `/reset-password`, a page that arrives with the web app
  in Phase 8; until then the reset is completed through the API.
- Production needs a real SMTP provider and HTTPS (secure cookies) — Phase 10.
- Moving email sending to the outbox (so a slow SMTP server never delays a request) is a
  later improvement once the worker relays the outbox.
