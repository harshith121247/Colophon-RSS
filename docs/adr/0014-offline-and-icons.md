# ADR 0014: Reading offline, and where website icons come from

**Status:** accepted (2026-12-23)

## Context

Readers want recent articles on a train, on a device they may share. They also recognise
websites by their icons, but most feeds name none, or name a wide logo.

## Decision

- **A small service worker (`apps/web/public/sw.js`) keeps recent articles.** It always prefers a
  fresh answer and uses the kept one only when there is no connection. The newest 30 articles of
  the open list are fetched quietly ahead of time, unless the device asks to save data.
- **Personal data has its own box**, emptied on sign-out, sign-in, account deletion, and whenever
  the server answers 401. An answer still on its way when the box is emptied is not put back.
  Searches are never kept.
- **Read, star and save wait for the connection** and are sent when it returns, while the page is
  open. Everything else says at once that there is no connection.
- **Icons are found by us, not by the browser.** Once a minute a maintenance job visits followed
  websites without an icon, through the safe fetcher and its per-site limits, reads the page's
  own icon links, and accepts only real pictures, judged by their bytes. SVG and ICO are never
  used. Readers get icons through the signed image proxy, so no website learns who reads it.
- An icon is looked for again after a month, or the next day if the website was unreachable.

## Consequences

- Closing the page while offline loses changes that were not sent yet.
- Websites with only an SVG or ICO icon show their first letter.
- Offline reading doesn't run in development, where files change under the same address.
