/** The catalog's websites together with what the platform knows about their feeds. */
import { CATALOG, type CatalogSite, type CatalogTopic } from '@colophon/contracts';
import { knownFeeds, type CoreContext, type KnownFeed } from '@colophon/core';

export interface Offer {
  topic: CatalogTopic;
  site: CatalogSite;
  feed: KnownFeed;
}

const URLS = CATALOG.flatMap((topic) => topic.sites.map((site) => site.feedUrl));

export const knownCatalog = (core: CoreContext) => knownFeeds(core, URLS);

/** Offered websites with a feed, by feed id. Everybody may read their articles (ADR 0016). */
export async function openOffers(core: CoreContext): Promise<Map<number, Offer>> {
  const known = await knownCatalog(core);
  const offers = new Map<number, Offer>();
  for (const topic of CATALOG)
    for (const site of topic.sites) {
      const feed = known.get(site.feedUrl);
      if (feed && !offers.has(feed.feedId)) offers.set(feed.feedId, { topic, site, feed });
    }
  return offers;
}
