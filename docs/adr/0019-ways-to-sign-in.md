# ADR 0019: Ways to sign in

Status: accepted (2026-12-28), extends ADR 0006

## Context

Colophon asked for an email and a password, and an address to be confirmed before the first visit.
The owner wants people to come in with Google, or with only their email address.

## Decision

- **One box for everybody.** An address gets a link that signs in; a new one also gets its account.
  The answer on screen is the same for known, new and refused addresses, so ADR 0006 still holds;
  only the email says more.
- **Links** work once, for 15 minutes, and only the newest. They open a page of ours that sends the
  token by POST, because some mail programs open links to check them and would use it up.
- **Google** by OpenID Connect's authorization code flow with state, nonce and PKCE, kept for ten
  minutes in an httpOnly cookie. We ask for address and name only and keep no Google token. The
  answer comes straight from Google over TLS, so its signature isn't checked again (allowed by
  OpenID Connect Core 3.1.3.7); issuer, audience, expiry and nonce are. The request goes through
  `packages/fetcher`, which learned to send a form and refuses to follow a redirect with one.
- **Accounts are matched by Google's number for the person**, never by address after the first
  time. The first time, an address connects to an existing account only if Google runs the mailbox
  (Gmail, or a Workspace domain). For others Google only knows who owned it once: those people get
  a link instead.
- **A password chosen before an address was confirmed is dropped** when its owner arrives by link
  or Google. Otherwise somebody could sign up with a stranger's address and wait.
- **Passwords stay** as a small second choice. Readers without one add it, or delete the account,
  through a link in their inbox.
- Without a Google key the button isn't shown, so a server works without Google.

## Consequences

- Being able to read somebody's email means being able to open their Colophon account. That was
  already true through "Forgot your password?".
- Every sign-in by link costs one of the 450 emails a day; sessions last 30 days, and Google and
  passwords cost none.
- Unconfirmed accounts made by asking for a link count towards `MAX_ACCOUNTS` until the clean-up
  removes them after a week; `LIMIT_LINK_PER_IP_PER_HOUR` limits filling the server that way.
