import { getDomain } from 'tldts';

/**
 * Query parameters that only track clicks. Stripped from canonical URLs (so one article
 * shared through different campaigns is recognized as one) and from links shown to readers.
 */
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'yclid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  'ref_src',
  'oly_anon_id',
  'oly_enc_id',
  'vero_id',
  'wt_mc',
  'twclid',
  'li_fat_id',
  'ttclid',
  '_openstat',
  'ss_campaign_id',
  'ck_subscriber_id',
]);

/** True for `utm_*` and the known click-ID parameters. */
export function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

/** Parses an absolute http(s) URL, or returns null. */
export function httpUrl(raw: string | null | undefined): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Resolves a possibly relative URL against a base; returns null for unusable values. */
export function resolveUrl(
  raw: string | null | undefined,
  base: string | null | undefined,
): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = base ? new URL(value, base) : new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Removes tracking parameters, keeping everything else (fragment included). Returns the
 * cleaned URL and how many parameters were removed.
 */
export function stripTrackingParams(raw: string): { url: string; removed: number } {
  const url = httpUrl(raw);
  if (!url) return { url: raw, removed: 0 };
  let removed = 0;
  for (const key of [...url.searchParams.keys()]) {
    if (isTrackingParam(key)) {
      url.searchParams.delete(key);
      removed++;
    }
  }
  if (removed === 0) return { url: raw, removed: 0 };
  return { url: url.href.replace(/\?(?=#|$)/, ''), removed };
}

/**
 * A stable form of an article URL for identity and dedup: lowercase host, no default port,
 * no fragment, no tracking parameters. Path and the other parameters are kept exactly,
 * since they can matter.
 */
export function canonicalUrl(raw: string | null | undefined): string | null {
  const resolved = resolveUrl(raw, null);
  if (!resolved) return null;
  const url = new URL(resolved);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (isTrackingParam(key)) url.searchParams.delete(key);
  }
  // URL already lowercases the host and drops default ports.
  return url.href.replace(/\?$/, '');
}

/** Registrable domain (example.co.uk), falling back to the hostname for IPs and unknowns. */
export function registrableDomain(hostname: string): string {
  return getDomain(hostname) ?? hostname.toLowerCase();
}

/** True when `host` is `domain` or a subdomain of it. */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  return h === domain || h.endsWith(`.${domain}`);
}
