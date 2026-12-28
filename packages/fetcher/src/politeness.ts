import { isIP } from 'node:net';
import { getDomain } from 'tldts';

export type PolitenessTier = 'domain' | 'shared-host';

export interface PolitenessKey {
  /** Rate-limit bucket key: one per site owner (or per shared host). */
  key: string;
  tier: PolitenessTier;
}

/**
 * Hosting platforms that serve many unrelated blogs from shared infrastructure. Each gets
 * one conservative bucket for all of its blogs, even where the Public Suffix List treats
 * every blog as a separate site (e.g. `*.github.io`, `*.blogspot.com`).
 */
export const SHARED_HOSTS: readonly string[] = [
  'substack.com',
  'medium.com',
  'blogspot.com',
  'blogger.com',
  'wordpress.com',
  'feedburner.com',
  'feedblitz.com',
  'tumblr.com',
  'ghost.io',
  'github.io',
  'gitlab.io',
  'beehiiv.com',
  'buttondown.email',
  'buttondown.com',
  'micro.blog',
  'bearblog.dev',
  'write.as',
  'svbtle.com',
  'hashnode.dev',
  'dev.to',
  'youtube.com',
  'reddit.com',
];

function sharedHostFor(hostname: string): string | undefined {
  return SHARED_HOSTS.find((shared) => hostname === shared || hostname.endsWith(`.${shared}`));
}

/**
 * The politeness key for a URL: the shared host if it is one, else the registrable domain
 * from the Public Suffix List, so `a.example.co.uk` and `b.example.co.uk` share a bucket.
 * IP addresses and unparseable hosts fall back to the host itself.
 */
export function politenessKey(rawUrl: string): PolitenessKey {
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return { key: rawUrl, tier: 'domain' };
  }
  const bare = hostname.replace(/^\[|\]$/g, '');
  const shared = sharedHostFor(bare);
  if (shared) return { key: shared, tier: 'shared-host' };
  if (isIP(bare)) return { key: bare, tier: 'domain' };
  return { key: getDomain(bare, { allowPrivateDomains: true }) ?? bare, tier: 'domain' };
}
