/**
 * @colophon/fetcher — the only outbound HTTP client (CLAUDE.md §5): SSRF guard, DNS
 * pinning, per-redirect checks, size/time limits, conditional GET, classified errors.
 */
export {
  createFetcher,
  DEFAULT_LIMITS,
  type FetchLimits,
  type FetchRequest,
  type FetchResult,
  type Fetcher,
  type FetcherOptions,
  type RedirectHop,
  type ResolvedAddress,
  type Resolver,
  type ServerHints,
} from './fetcher';
export { classifyError, type FetchErrorClass } from './errors';
export { buildUserAgent, parseCacheMaxAge, parseRetryAfter, MAX_HINT_MS } from './headers';
export { publicAddressesOnly, type AddressPolicy } from './ip-policy';
export { SHARED_HOSTS, politenessKey, type PolitenessKey, type PolitenessTier } from './politeness';
