# 0007 — The fetcher's safety model

- **Status:** accepted
- **Date:** 2026-12-21
- **Phase:** 3

## Context

Colophon fetches URLs that any user can submit. Without care, a "feed" URL can make our
server read its own internals (SSRF: cloud metadata at 169.254.169.254, Redis, Postgres,
admin panels), exhaust memory (huge or decompression-bomb bodies), or tie up workers
(servers that never answer). The fetcher must be the single, safe way out.

## Decision

- **One client.** All outbound HTTP to user-supplied addresses goes through
  `@colophon/fetcher`; lint forbids `fetch`, `undici`, `node:http(s)` clients elsewhere.
  Built on Node's own `http`, `https`, `dns`, and `zlib`: no third-party HTTP library.
- **Address policy.** Only public unicast addresses: private, loopback, link-local,
  carrier-grade NAT, documentation, benchmarking, multicast, and reserved ranges are
  refused, as are IPv4-mapped IPv6 forms of them and IPv6 translation/tunnel prefixes
  (NAT64, 6to4, Teredo), which can wrap an internal IPv4 address. Decimal, hex, and octal
  IP spellings are normalized by the URL parser before the check.
- **Every hop, every answer.** Redirects are followed manually and each hop is checked
  again. If any address a host resolves to is internal, the fetch is refused (a mixed
  answer is a rebinding trick).
- **DNS pinning.** The connection goes to exactly the address that was checked (a custom
  `lookup`), so a DNS answer cannot change between the check and the connect. TLS still
  verifies the certificate against the host name.
- **Limits.** Body cap applies to bytes received _and_ to the decompressed size; connect,
  idle-read, and total deadlines; at most 5 redirects; loop detection; only http(s); no
  credentials in URLs. Conditional-GET validators are never sent to a redirect target.
- **Classified results, no throws.** Every failure becomes one of `dns`, `timeout`, `tls`,
  `network`, `http_4xx`, `http_5xx`, `rate_limited`, `parse`, `too_large`, `blocked_ssrf`,
  `invalid_url`; the scheduler decides backoff and health from these.
- **Honest identity.** User-Agent `Colophon/1.0 (+contact URL; N subscribers)`; contact
  URL is the GitHub repository until the project has a domain.
- **Tests never loosen the guard.** Tests reach the local fixture server only through
  `allowFixtureServer` (exactly 127.0.0.1; every other internal range stays blocked) and a
  fake resolver, both in `@colophon/fetcher/testing`, which lint forbids in production
  code. Negative tests cover metadata, private ranges, IP spellings, redirects to internal
  addresses, mixed DNS answers, and rebinding.
- **Object storage is not user traffic.** Raw payloads go to our own S3-compatible
  storage with `@aws-sdk/client-s3`. That endpoint comes from our configuration, never
  from users, and is internal by design (SeaweedFS in Compose), so it deliberately does
  not pass through the SSRF fetcher. SeaweedFS runs with credentials even locally
  (`infra/docker/seaweedfs-s3.json`, dev-only placeholders).

## Consequences

- Feeds hosted on private networks can never be subscribed to — intended for a public app.
- Following redirects manually costs a little code but makes each hop auditable and the
  redirect history available to the scheduler (permanent-redirect handling, ADR 0008).
- New dependency `tldts` (Public Suffix List) lives in the fetcher for politeness keys.
