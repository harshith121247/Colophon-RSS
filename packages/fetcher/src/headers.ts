/** Longest wait we accept from a server hint; beyond this the scheduler's own caps apply. */
export const MAX_HINT_MS = 7 * 24 * 60 * 60 * 1000;

type HeaderValue = string | string[] | undefined;

function first(value: HeaderValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function clamp(ms: number): number {
  return Math.min(Math.max(0, Math.round(ms)), MAX_HINT_MS);
}

/** `Retry-After` as delay-seconds or an HTTP date, in ms from `nowMs`. */
export function parseRetryAfter(value: HeaderValue, nowMs: number): number | null {
  const raw = first(value)?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return clamp(Number(raw) * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : clamp(at - nowMs);
}

/**
 * How long the server says the response stays fresh: `s-maxage`/`max-age` from
 * Cache-Control, else `Expires`. `no-store`/`no-cache` mean no hint (not "refetch now").
 */
export function parseCacheMaxAge(
  cacheControl: HeaderValue,
  expires: HeaderValue,
  nowMs: number,
): number | null {
  const cc = first(cacheControl)?.toLowerCase() ?? '';
  const directive =
    /(?:^|,)\s*s-maxage\s*=\s*"?(\d+)"?/.exec(cc) ?? /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/.exec(cc);
  if (directive?.[1]) return clamp(Number(directive[1]) * 1000);
  if (/(?:^|,)\s*no-(?:store|cache)\b/.test(cc)) return null;
  const exp = first(expires)?.trim();
  if (!exp) return null;
  const at = Date.parse(exp);
  return Number.isNaN(at) ? null : clamp(at - nowMs);
}

/** `Colophon/1.0 (+https://…; 12 subscribers)` — tells site owners who we are. */
export function buildUserAgent(version: string, contactUrl: string) {
  return (subscriberCount: number): string =>
    `Colophon/${version} (+${contactUrl}; ${String(subscriberCount)} ${subscriberCount === 1 ? 'subscriber' : 'subscribers'})`;
}
