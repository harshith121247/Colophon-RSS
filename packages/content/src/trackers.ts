import { hostMatches, httpUrl } from './urls';

/**
 * Hosts (and optional path prefixes) whose images exist only to report that an article was
 * opened. Kept short and curated: a false positive deletes a real picture.
 */
const TRACKER_IMAGES: { host: string; path?: string }[] = [
  { host: 'pixel.wp.com' },
  { host: 'stats.wordpress.com' },
  { host: 'feeds.feedburner.com', path: '/~r/' },
  { host: 'feeds.feedburner.com', path: '/~ff/' },
  { host: 'feeds.feedburner.com', path: '/~a/' },
  { host: 'feedproxy.google.com', path: '/~r/' },
  { host: 'feeds.feedblitz.com', path: '/~/i/' },
  { host: 'google-analytics.com' },
  { host: 'googletagmanager.com' },
  { host: 'doubleclick.net' },
  { host: 'pixel.quantserve.com' },
  { host: 'scorecardresearch.com' },
  { host: 'facebook.com', path: '/tr' },
  { host: 'pixel.facebook.com' },
  { host: 'bat.bing.com' },
  { host: 'analytics.twitter.com' },
  { host: 't.co', path: '/i/adsct' },
  { host: 'px.ads.linkedin.com' },
  { host: 'ct.pinterest.com' },
  { host: 'pixel.mathtag.com' },
  { host: 'pixel.adsafeprotected.com' },
  { host: 'pixel.tapad.com' },
  { host: 'beacon.krxd.net' },
  { host: 'mc.yandex.ru' },
  { host: 'counter.yadro.ru' },
  { host: 'pi.pardot.com' },
  { host: 'track.hubspot.com' },
  { host: 'list-manage.com', path: '/track/' },
  { host: 'medium.com', path: '/_/stat' },
  { host: 'substack.com', path: '/o/' },
  { host: 'mailchimp.com', path: '/track/' },
  { host: 'convertkit-mail.com', path: '/o/' },
  { host: 'sendgrid.net', path: '/wf/open' },
  { host: 'rss.buysellads.com' },
  { host: 'pubads.g.doubleclick.net' },
];

/** Links that only exist for share counters and ads (FeedBurner "flare"). */
const TRACKER_LINKS: { host: string; path: string }[] = [
  { host: 'feeds.feedburner.com', path: '/~ff/' },
  { host: 'feeds.feedburner.com', path: '/~a/' },
  { host: 'feeds.feedblitz.com', path: '/~/t/' },
  { host: 'rss.buysellads.com', path: '/click' },
];

function matches(url: URL, rules: { host: string; path?: string }[]): boolean {
  return rules.some(
    (rule) =>
      hostMatches(url.hostname, rule.host) && (!rule.path || url.pathname.startsWith(rule.path)),
  );
}

/** True for images from known tracking services. */
export function isTrackerImageUrl(raw: string): boolean {
  const url = httpUrl(raw);
  return url ? matches(url, TRACKER_IMAGES) : false;
}

/** True for share-counter and ad links that carry no content. */
export function isTrackerLinkUrl(raw: string): boolean {
  const url = httpUrl(raw);
  return url ? matches(url, TRACKER_LINKS) : false;
}

/** A 1×1 (or 0×0) image is a tracking pixel whatever its host. */
export function isPixelSized(width: string | null, height: string | null): boolean {
  const size = (v: string | null) => (v === null ? null : Number.parseFloat(v));
  const w = size(width);
  const h = size(height);
  return (w !== null && w <= 1 && (h === null || h <= 1)) || (h !== null && h <= 1 && w === null);
}
