# ADR 0013: How the web app talks to the API, and how it looks right at once

**Status:** accepted (2026-12-23), extended as Phase 8 continues

## Context

The website is a Next.js app served next to the API on one address. Its security policy allows
no inline styles or scripts, readers choose how articles look, and the reading screens change
constantly through live updates and keyboard actions.

## Decision

- **The browser asks the API directly** (`/api/*`, same address, session cookie), through one
  function, `api()`, and TanStack Query. The Next.js server draws the frame of each page and
  sends visitors without a session cookie to sign in. It never calls the API or decides who
  someone is: the cookie's presence is only a hint, and the API checks it on every request.
- **Look settings are saved in the account** (`users.preferences`, merged in the database so
  two tabs don't undo each other) and copied to a `colophon_look` cookie. The server reads the
  cookie to draw the first page in the right theme, with no flash. The cookie holds five
  setting words, nothing personal, and unknown words fall back to defaults.
- **They are attributes on `<html>`** (`data-theme`, `data-text`…) that `tokens.css` answers,
  because the security policy refuses `style="…"` in the page.
- **Where the reader is lives in the address**, read directly from it. Next.js's own hook
  reports changes slightly late, which lost letters typed right after opening search.
- **Fonts come from the `@fontsource-variable` packages** and are served by us. Unlike
  `next/font`, they include every alphabet the fonts have, each downloaded only when a page
  uses it, which matters for feeds in other languages.
- **Changing the password** ends every other session and cancels unused reset links. Password
  checks on a signed-in account count against the same limit as signing in, so a stolen
  session can't be used to guess the password. Like the rest of accounts, settings are not
  reading state and write no undo events.
- **Browser tests** drive the real website and API on a throwaway database, behind one address
  as in production, with an in-memory inbox. Any script error or blocked resource fails them.

## Consequences

- Pages show a brief loading state while the first data arrives.
- Changing the theme in one browser reaches another one after its next load, not at once.
- The test server is a small stand-in for Caddy; the Docker check in CI still covers Caddy.
