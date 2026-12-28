import { hostMatches, httpUrl } from './urls';

/**
 * Redirectors that carry the destination in their own URL: unwrapped without any request.
 * Each rule names the host and how to read the target.
 */
const OFFLINE: { host: string; path?: string; read: (url: URL) => string | null }[] = [
  {
    host: 'google.com',
    path: '/url',
    read: (u) => u.searchParams.get('q') ?? u.searchParams.get('url'),
  },
  { host: 'l.facebook.com', read: (u) => u.searchParams.get('u') },
  { host: 'lm.facebook.com', read: (u) => u.searchParams.get('u') },
  { host: 'l.instagram.com', read: (u) => u.searchParams.get('u') },
  { host: 'out.reddit.com', read: (u) => u.searchParams.get('url') },
  { host: 'youtube.com', path: '/redirect', read: (u) => u.searchParams.get('q') },
  { host: 'slack-redir.net', read: (u) => u.searchParams.get('url') },
  { host: 't.umblr.com', read: (u) => u.searchParams.get('z') },
  { host: 'exit.sc', read: (u) => u.searchParams.get('url') },
  { host: 'safelinks.protection.outlook.com', read: (u) => u.searchParams.get('url') },
  { host: 'href.li', read: (u) => decodeURIComponent(u.search.slice(1)) || null },
  { host: 'linkedin.com', path: '/redir/redirect', read: (u) => u.searchParams.get('url') },
  {
    host: 'disq.us',
    path: '/url',
    read: (u) => u.searchParams.get('url')?.replace(/:[^:]*$/, '') ?? null,
  },
];

/**
 * Shorteners and click trackers whose destination is only known by asking them. These are
 * resolved through the safe fetcher by the worker (bounded, cached); see ADR 0010.
 */
const NETWORK: { host: string; path?: string }[] = [
  { host: 't.co' },
  { host: 'bit.ly' },
  { host: 'j.mp' },
  { host: 'lnkd.in' },
  { host: 'buff.ly' },
  { host: 'ow.ly' },
  { host: 'dlvr.it' },
  { host: 'ift.tt' },
  { host: 'trib.al' },
  { host: 'tinyurl.com' },
  { host: 'is.gd' },
  { host: 'rebrand.ly' },
  { host: 'fb.me' },
  { host: 'wp.me' },
  { host: 'feedproxy.google.com', path: '/~r/' },
  { host: 'feeds.feedburner.com', path: '/~r/' },
  { host: 'substack.com', path: '/redirect/' },
  { host: 'click.convertkit-mail.com' },
];

const MAX_OFFLINE_HOPS = 3;

/** Unwraps redirectors that carry their target in the URL; null when nothing applies. */
export function decloakOffline(raw: string): string | null {
  let current = raw;
  let changed = false;
  for (let hop = 0; hop < MAX_OFFLINE_HOPS; hop++) {
    const url = httpUrl(current);
    if (!url) break;
    const rule = OFFLINE.find(
      (r) => hostMatches(url.hostname, r.host) && (!r.path || url.pathname.startsWith(r.path)),
    );
    if (!rule) break;
    const target = httpUrl(rule.read(url));
    if (!target) break;
    current = target.href;
    changed = true;
  }
  return changed ? current : null;
}

/** True for shorteners and click trackers that need a request to resolve. */
export function needsNetworkDecloak(raw: string): boolean {
  const url = httpUrl(raw);
  if (!url) return false;
  return NETWORK.some(
    (r) => hostMatches(url.hostname, r.host) && (!r.path || url.pathname.startsWith(r.path)),
  );
}
