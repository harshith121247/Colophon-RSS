import { sniffImageType } from '@colophon/content';
import {
  saveSiteIcon,
  sitesWantingIcons,
  type CoreContext,
  type SiteToCheck,
} from '@colophon/core';
import { discoverIcons } from '@colophon/feed-normalizer';
import { politenessKey, type FetchResult, type Fetcher } from '@colophon/fetcher';
import type { Counter, Logger } from '@colophon/observability';
import type { ConcurrencyLimiter, TokenBuckets } from '@colophon/rate-limit';
import { decodeHtml } from './extract';
import type { PolitenessSettings } from './fetch';

export interface SiteIconDeps {
  core: CoreContext;
  fetcher: Fetcher;
  buckets: TokenBuckets;
  concurrency: ConcurrencyLimiter;
  politeness: PolitenessSettings;
  logger: Logger;
  /** Websites visited per sweep, and how many at once. */
  maxSites: number;
  parallel: number;
  /** Feed addresses in the catalog, which need an icon before anyone follows them. */
  offered?: string[];
  checks?: Counter<'result'>;
}

export type SiteIconOutcome = 'found' | 'none' | 'unreachable' | 'deferred';
export type SiteIconTotals = Record<SiteIconOutcome, number>;

/** An icon is tiny; anything larger is a mistake we needn't download. */
const MAX_ICON_BYTES = 512 * 1024;
/** Addresses tried per website: with the page itself, within one site's burst of requests. */
const MAX_TRIES = 2;

/** One request under the same per-site limits as feed fetching; null when it isn't our turn. */
async function politely(
  deps: SiteIconDeps,
  request: Parameters<Fetcher['fetch']>[0],
): Promise<FetchResult | null> {
  const { key: site, tier } = politenessKey(request.url);
  const bucket = tier === 'shared-host' ? deps.politeness.sharedHost : deps.politeness.domain;
  const token = await deps.buckets.take({ name: `fetch-${tier}`, ...bucket }, site);
  if (!token.allowed) return null;
  const holder = `icon-${request.url.slice(0, 200)}`;
  const slot = await deps.concurrency.acquire(
    site,
    holder,
    deps.politeness.perSiteConcurrency,
    deps.politeness.holdMs,
  );
  if (!slot) return null;
  try {
    return await deps.fetcher.fetch(request);
  } finally {
    await deps.concurrency.release(site, holder);
  }
}

async function checkSite(site: SiteToCheck, deps: SiteIconDeps): Promise<SiteIconOutcome> {
  const page = await politely(deps, { url: site.siteUrl, accept: 'text/html, */*;q=0.1' });
  if (page === null) return 'deferred';
  if (page.kind !== 'ok') {
    await saveSiteIcon(deps.core, site.feedIds, 'unreachable');
    return 'unreachable';
  }
  const html = decodeHtml(page.body, page.contentType);
  for (const url of discoverIcons(html, page.finalUrl).slice(0, MAX_TRIES)) {
    const icon = await politely(deps, { url, accept: 'image/*', maxBodyBytes: MAX_ICON_BYTES });
    // Out of turns for this website: nothing is recorded, so the next sweep starts it again.
    if (icon === null) return 'deferred';
    // Judged by its bytes, whatever the server calls it.
    if (icon.kind !== 'ok' || !sniffImageType(icon.body)) continue;
    await saveSiteIcon(deps.core, site.feedIds, { iconUrl: url });
    return 'found';
  }
  await saveSiteIcon(deps.core, site.feedIds, { iconUrl: null });
  return 'none';
}

/** Looks up the icons of websites that need one. Safe to run again or at the same time. */
export async function findSiteIcons(deps: SiteIconDeps): Promise<SiteIconTotals> {
  const totals: SiteIconTotals = { found: 0, none: 0, unreachable: 0, deferred: 0 };
  const sites = await sitesWantingIcons(deps.core, deps.maxSites, deps.offered);
  const next = sites.values();
  const visit = async () => {
    for (const site of next) {
      const outcome = await checkSite(site, deps);
      totals[outcome] += 1;
      deps.checks?.inc({ result: outcome });
      deps.logger.debug({ feedIds: site.feedIds, outcome }, 'website icon checked');
    }
  };
  await Promise.all(Array.from({ length: deps.parallel }, visit));
  return totals;
}
