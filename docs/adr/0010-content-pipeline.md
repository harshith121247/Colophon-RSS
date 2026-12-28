# 0010 — Content pipeline: sanitizing, trackers, full text, image proxy

- **Status:** accepted
- **Date:** 2026-12-22
- **Phase:** 5

## Context

Feed and article HTML comes from strangers and is shown inside a signed-in app, so it is the
main cross-site-scripting risk. It also carries trackers (pixels, tagged links, redirectors)
that would follow readers around, and many feeds send only a teaser. Everything shown to
users must be safe and private, processed once, and re-processable when the rules improve.

## Decision

**Sanitizer (`packages/content`)**

- DOMPurify on jsdom. jsdom is the DOM DOMPurify officially supports; linkedom is lighter
  but has had sanitizer bypasses. jsdom runs no scripts and loads no resources.
- Three passes:
  1. **Tidy the untrusted tree.** It is parsed inertly in a `<template>`. Lazy images become
     plain images, and `<noscript>` fallbacks are kept unless a lazy placeholder already
     shows that image. YouTube and Vimeo iframes are rebuilt as their privacy-mode players
     (`youtube-nocookie.com`, Vimeo with `dnt=1`) with a fixed sandbox. Other iframes and all
     `<audio>`/`<video>` become plain links.
  2. **DOMPurify with an allowlist.**
     - Tags: text, structure, links, images and `<picture>`, tables, code, quotes, `details`.
     - Attributes: no `id`, `name`, `class` or `style` (they would allow DOM clobbering and
       style hijacking); address attributes only on the tags that use them.
     - Schemes: only `http(s)` and `mailto`. Relative paths are dropped afterwards, except
       our exact signed proxy paths.
  3. **The already-safe tree:**
     - Remove trackers: 1×1 images and a short curated host list.
     - Strip tracking parameters (one list, shared with the feed normalizer).
     - Unwrap redirectors that carry their target in the URL (Google, Facebook, Reddit,
       Outlook Safe Links, …).
     - Rewrite images to signed proxy URLs and collect the link graph.
- **The final HTML is parsed once more, in standards mode, and run through DOMPurify
  again.** Editing a tree can create shapes, such as a `<p>` inside a `<p>`, that a browser
  re-reads differently. DOMPurify's own string parsing uses quirks mode, where a `<table>`
  may sit inside a `<p>`. The property test found both. After this pass, what we store is
  exactly what the reader's page parses. Fixed attributes (`rel`, `loading`, `decoding`) are
  added after it.
- `SANITIZER_VERSION` marks stored output. Bumping it is how a rule change reaches existing
  articles (see Reprocessing).
- jsdom frees a parse's memory on a later event-loop turn. The sanitizer yields before each
  article, so tight loops don't pile up memory (about 50 KB per parse otherwise).

**Short links**

- Shorteners (`t.co`, `bit.ly`, FeedBurner `~r`, …) are resolved through the safe fetcher:
  at most 20 per article, with the same per-site politeness buckets as feeds, a 64 KB body
  cap, and answers cached in Redis for 30 days (failures for one day).
- No token means the link stays as it is this time. A redirect into a private address is
  never adopted.

**Full text (`packages/extractor`)**

- Per feed `full_text_mode`:
  - `auto` (default): fetch only for teasers (under 150 words, or ending in "…" or
    "Continue reading").
  - `always`
  - `never`
- It is set per feed, not per user, because a feed is fetched once for everyone. Whether a
  reader sees the full text is a display choice for Phases 6 and 8.
- Mozilla Readability on jsdom; its output goes through the same sanitizer.
- Outcomes: `ok`, `empty` (too little text, or no more than the feed), `paywalled`
  (`isAccessibleForFree:false` or paywall vendor markup), `failed`, or `skipped` (not
  HTML).
- A failed retry never erases an earlier good extraction.
- The raw page is stored gzipped under `snapshots/{day}/` for 30 days, like raw feed bodies,
  so a better extractor can redo articles without visiting sites again.

**Pipeline**

- Ingest writes `entries.ingested`. The scheduler relays it to the `content` queue.
- The content job, in one transaction per entry:
  - stores the sanitized summary and content (and re-sanitizes any earlier full text);
  - stores word count and the removal report;
  - replaces the entry's `entry_links` rows;
  - for teasers, writes `entry.extract`, which the scheduler relays to the `extract` queue.
- A save is skipped when the entry's content hash changed since it was read. The newer
  ingest queued its own job.
- Extraction fetches are polite (token bucket and per-site slot); without either the job
  is deferred, never busy-waiting.
- Articles with `sanitizer_version = 0` are not cleaned yet and must never be returned by
  the API (Phase 6).

**Reprocessing**

- A maintenance sweep runs every 10 minutes. It queues entries below `SANITIZER_VERSION`
  (500 per job, up to 20,000 per sweep), and good extractions below `EXTRACTOR_VERSION`
  that still have a snapshot.
- Job ids name the range and target version, so a repeated sweep adds nothing.
- `pnpm content:reprocess [--feed <id>] [--all]` does the same immediately. `--all` also
  redoes entries already at the current version, for a tracker-list change shipped
  without a version bump.

**Image proxy**

- Images are rewritten at sanitize time to `/api/img/{keyId}/{hmac}/{base64url(url)}`.
- Signing at ingest makes serving free (no HTML rewriting per request).
- The key id allows rotation: `IMAGE_PROXY_KEYS` lists several keys; the first signs and all
  verify. To rotate, put a new key first, run `pnpm content:reprocess --all`, then remove the
  old key.
- The route serves only URLs we signed, fetched through the SSRF-guarded fetcher.
- Type comes from the bytes: JPEG, PNG, GIF, WebP, AVIF. SVG is refused because it can carry
  scripts.
- Limits: 10 MB per image, and its own per-IP limit (600 per minute by default).
- Response headers: `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
  `Cross-Origin-Resource-Policy: same-origin`.
- Caching:
  - Images are kept in object storage under `img/` for `IMAGE_CACHE_DAYS` (30). The
    retention job deletes older ones; the next view fetches again.
  - One fetch per image: in-process sharing, plus a short Redis lock across processes.
  - Failures are remembered for 10 minutes.
- No resizing in v1. It would need `sharp`, which needs a native install script.

**CSP**

- **Web pages:** a per-request nonce set in Next.js's `proxy.ts`, so pages render
  dynamically.
  - `script-src 'self' 'nonce-…' 'strict-dynamic'`; no `unsafe-inline`, and `unsafe-eval`
    only in development.
  - `img-src 'self' blob:` (all remote images go through the proxy).
  - `frame-src` lists only the two embed players.
  - `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.
  - `upgrade-insecure-requests` only on HTTPS origins.
- **API responses:** `default-src 'none'; frame-ancestors 'none'`.

## Consequences

- Tests:
  - 348 attack examples (DOMPurify's fixtures and the OWASP filter-evasion cheat sheet,
    CC BY-SA 4.0, in `fixtures/xss/third-party`, plus 25 feed-specific ones).
  - Each must produce safe output, execute nothing with scripts enabled, and be unchanged
    when cleaned again.
  - A property test generates random hostile markup (5,000 cases run once by hand; 400 in
    every check).
- Reprocessing 10,000 entries after a version bump updates every one with the same number
  of entries and link rows, and a second sweep queues nothing (`content.int.test.ts`).
- The sanitizer costs about 10 ms per typical article (two passes). At v1 volumes (tens of
  thousands of new articles a day) that is minutes of CPU per day.
- Content that relied on classes, inline styles, forms, SVG, or other embeds loses them.
  This is deliberate; the text and images remain.
- Rotating the image key requires re-signing stored articles. Readers of old ones see broken
  images for a removed key until that finishes.
- Full text is fetched only for teaser feeds, so most articles never cause a visit to the
  source site beyond the feed itself.
