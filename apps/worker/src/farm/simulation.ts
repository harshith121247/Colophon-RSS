import { createHash } from 'node:crypto';
import { processJobSchema, type FetchJob, type Random } from '@colophon/contracts';
import {
  FEED_FETCHED_TOPIC,
  claimDueFeeds,
  relayOutbox,
  type CoreContext,
  type ClaimedFeed,
} from '@colophon/core';
import { SHARED_HOSTS, politenessKey, type FetchResult, type Fetcher } from '@colophon/fetcher';
import { runFetchJob, type FetchDeps, type PolitenessSettings } from '../processors/fetch';
import { runProcessJob, type ProcessDeps } from '../processors/process';

/**
 * A synthetic feed farm (ROADMAP Phase 3 exit criterion): thousands of simulated sites
 * driven through the real scheduler claim, the real fetch job, real Redis politeness, and
 * real Postgres, under fake time. Only the websites are simulated.
 */

export interface SimulatedFeed {
  url: string;
  /** Mean seconds between posts. */
  meanGapSeconds: number;
  behavior: 'normal' | 'down' | 'gone' | 'flaky' | 'slow-down';
  /** What the site serves (Phase 4): `rss-no-guid` items are identified by link only. */
  format: 'rss' | 'atom' | 'json' | 'rss-no-guid';
  /** Re-issues every item id once, two hours in (a CMS migration). */
  reGuid: boolean;
}

const FORMATS: SimulatedFeed['format'][] = ['rss', 'rss', 'atom', 'json', 'rss-no-guid'];

/** Deterministic farm layout: shared hosts, a few big sites, a long tail of small ones. */
export function generateFarm(count: number, random: Random): SimulatedFeed[] {
  const feeds: SimulatedFeed[] = [];
  const bigSites = Array.from({ length: 20 }, (_, i) => `big${String(i)}.example`);
  for (let i = 0; i < count; i++) {
    const r = random.next();
    let host: string;
    if (r < 0.4) {
      const shared = SHARED_HOSTS[Math.floor(random.next() * 8)] ?? 'substack.com';
      host = `blog${String(i)}.${shared}`;
    } else if (r < 0.55) {
      host = `feeds.${bigSites[Math.floor(random.next() * bigSites.length)] ?? 'big0.example'}`;
    } else {
      host = `site${String(Math.floor(random.next() * count * 0.4))}.example`;
    }
    // Posting gaps from ~20 minutes to ~10 days, log-uniform.
    const meanGapSeconds = Math.exp(
      Math.log(1200) + random.next() * (Math.log(864_000) - Math.log(1200)),
    );
    const b = random.next();
    const behavior =
      b < 0.02
        ? 'down'
        : b < 0.025
          ? 'gone'
          : b < 0.04
            ? 'flaky'
            : b < 0.05
              ? 'slow-down'
              : 'normal';
    const format = FORMATS[Math.floor(random.next() * FORMATS.length)] ?? 'rss';
    const reGuid = format !== 'rss-no-guid' && random.next() < 0.03;
    feeds.push({
      url: `https://${host}/feed/${String(i)}.xml`,
      meanGapSeconds,
      behavior,
      format,
      reGuid,
    });
  }
  return feeds;
}

/** Items in each served document; older posts fall out of the feed. */
const WINDOW = 15;
const BACK_CATALOGUE = 12;

const CONTENT_TYPES: Record<SimulatedFeed['format'], string> = {
  rss: 'application/rss+xml; charset=utf-8',
  'rss-no-guid': 'application/rss+xml',
  atom: 'application/atom+xml',
  json: 'application/feed+json',
};

/** What one simulated site has published, and which posts it has ever served. */
export interface SiteState {
  posts: { n: number; postedMs: number; version: number }[];
  nextPostMs: number;
  lastServedMs: number | null;
  reGuided: boolean;
  /** Post numbers that appeared in at least one served document: the expected entries. */
  served: Set<number>;
}

/** Renders a real feed document in the site's format. */
export function renderFeed(
  feed: SimulatedFeed,
  posts: SiteState['posts'],
  reGuided: boolean,
): string {
  const origin = new URL(feed.url).origin;
  const id = (n: number) => `${reGuided ? 'v2-' : ''}post-${String(n)}`;
  const link = (n: number) => `${origin}/posts/${String(n)}`;
  const body = (p: SiteState['posts'][number]) =>
    `<p>Post ${String(p.n)}, revision ${String(p.version)}. <a href="/posts/${String(p.n)}">Permalink</a></p>`;
  const newestFirst = [...posts].reverse();
  if (feed.format === 'json') {
    return JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: `Site ${origin}`,
      home_page_url: `${origin}/`,
      items: newestFirst.map((p) => ({
        id: id(p.n),
        url: link(p.n),
        title: `Post ${String(p.n)}`,
        content_html: body(p),
        date_published: new Date(p.postedMs).toISOString(),
      })),
    });
  }
  const esc = (html: string) => html.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  if (feed.format === 'atom') {
    return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom">
<title>Site ${origin}</title><link href="${origin}/"/><id>${origin}/</id>
${newestFirst
  .map(
    (p) =>
      `<entry><id>tag:${new URL(origin).host},2026:${id(p.n)}</id><title>Post ${String(p.n)}</title>` +
      `<link rel="alternate" href="${link(p.n)}"/><updated>${new Date(p.postedMs).toISOString()}</updated>` +
      `<content type="html">${esc(body(p))}</content></entry>`,
  )
  .join('\n')}</feed>`;
  }
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>
<title>Site ${origin}</title><link>${origin}/</link>
${newestFirst
  .map(
    (p) =>
      `<item>${feed.format === 'rss' ? `<guid isPermaLink="false">${id(p.n)}</guid>` : ''}` +
      `<title>Post ${String(p.n)}</title><link>${link(p.n)}</link>` +
      `<pubDate>${new Date(p.postedMs).toUTCString()}</pubDate>` +
      `<description><![CDATA[${body(p)}]]></description></item>`,
  )
  .join('\n')}</channel></rss>`;
}

/** One actual network fetch, as the simulated website saw it. */
export interface FetchVisit {
  site: string;
  tier: 'domain' | 'shared-host';
  atMs: number;
}

/**
 * Simulated websites. Posts arrive as a Poisson process per feed; a fetch returns new
 * content if anything was posted since the last fetch we answered.
 */
export function simulatedFetcher(
  farm: SimulatedFeed[],
  clock: { nowMs(): number },
  random: Random,
  visits: FetchVisit[],
  served = new Map<string, SiteState>(),
): Fetcher {
  const byUrl = new Map(farm.map((f) => [f.url, f]));
  const sites = served;
  const startMs = clock.nowMs();
  const exp = (mean: number) => -Math.log(1 - random.next()) * mean * 1000;
  // Every site already has a back catalogue when we first visit it.
  const newSite = (feed: SimulatedFeed, now: number): SiteState => ({
    posts: Array.from({ length: BACK_CATALOGUE }, (_, n) => ({
      n,
      postedMs: now - (BACK_CATALOGUE - n) * feed.meanGapSeconds * 1000,
      version: 0,
    })),
    nextPostMs: now + exp(feed.meanGapSeconds),
    lastServedMs: null,
    reGuided: false,
    served: new Set(),
  });

  return {
    fetch(request) {
      const now = clock.nowMs();
      const feed = byUrl.get(request.url);
      const { key, tier } = politenessKey(request.url);
      visits.push({ site: key, tier, atMs: now });
      const base = { finalUrl: request.url, redirects: [], durationMs: 50 };
      const hints = { cacheMaxAgeMs: null, retryAfterMs: null };
      if (!feed) {
        return Promise.resolve({
          ...base,
          kind: 'error',
          errorClass: 'dns',
          message: 'unknown',
          status: null,
          hints,
        });
      }
      const error = (
        status: number,
        errorClass: 'http_5xx' | 'http_4xx' | 'rate_limited',
        retryAfterMs: number | null = null,
      ): FetchResult => ({
        ...base,
        kind: 'error',
        errorClass,
        message: String(status),
        status,
        hints: { cacheMaxAgeMs: null, retryAfterMs },
      });
      if (feed.behavior === 'down') return Promise.resolve(error(503, 'http_5xx'));
      if (feed.behavior === 'gone') return Promise.resolve(error(410, 'http_4xx'));
      if (feed.behavior === 'flaky' && random.next() < 0.3)
        return Promise.resolve(error(502, 'http_5xx'));
      if (feed.behavior === 'slow-down' && random.next() < 0.2) {
        return Promise.resolve(error(429, 'rate_limited', 2 * 3600_000));
      }

      const site = sites.get(feed.url) ?? newSite(feed, now);
      sites.set(feed.url, site);
      let changed = site.lastServedMs === null;
      while (site.nextPostMs <= now) {
        site.posts.push({ n: site.posts.length, postedMs: site.nextPostMs, version: 0 });
        site.nextPostMs += exp(feed.meanGapSeconds);
        changed = true;
      }
      // Authors sometimes fix a typo in a recent post.
      const newest = site.posts.at(-1);
      if (newest && random.next() < 0.02) {
        newest.version += 1;
        changed = true;
      }
      if (feed.reGuid && !site.reGuided && now - startMs >= 2 * 3600_000) {
        site.reGuided = true;
        changed = true;
      }
      if (!changed) {
        return Promise.resolve({
          ...base,
          kind: 'not_modified',
          status: 304,
          reason: 'http_304',
          etag: '"e"',
          lastModified: null,
          hints,
        });
      }
      site.lastServedMs = now;
      const window = site.posts.slice(-WINDOW);
      for (const post of window) site.served.add(post.n);
      const body = Buffer.from(renderFeed(feed, window, site.reGuided));
      return Promise.resolve({
        ...base,
        kind: 'ok',
        status: 200,
        body,
        bodyHash: createHash('sha256').update(body).digest('hex'),
        contentType: CONTENT_TYPES[feed.format],
        etag: '"e"',
        lastModified: null,
        hints,
      });
    },
  };
}

/**
 * Replays every visit against an independent token bucket per site and returns visits
 * that exceeded the allowance. Must be zero.
 */
export function politenessViolations(
  visits: FetchVisit[],
  politeness: PolitenessSettings,
): FetchVisit[] {
  const state = new Map<string, { tokens: number; atMs: number }>();
  const violations: FetchVisit[] = [];
  for (const visit of [...visits].sort((a, b) => a.atMs - b.atMs)) {
    const spec = visit.tier === 'shared-host' ? politeness.sharedHost : politeness.domain;
    const key = `${visit.tier}:${visit.site}`;
    const s = state.get(key) ?? { tokens: spec.capacity, atMs: visit.atMs };
    const tokens = Math.min(
      spec.capacity,
      s.tokens + ((visit.atMs - s.atMs) / 1000) * spec.refillPerSecond,
    );
    // A tiny epsilon absorbs floating-point refill rounding, nothing more.
    if (tokens < 1 - 1e-6) violations.push(visit);
    state.set(key, { tokens: tokens - 1, atMs: visit.atMs });
  }
  return violations;
}

export interface FarmOptions {
  core: CoreContext & { clock: { nowMs(): number; advance(ms: number): void } };
  deps: Omit<FetchDeps, 'core' | 'fetcher'>;
  fetcher: Fetcher;
  hours: number;
  /** Simulated seconds per step. */
  stepSeconds: number;
  /** Fetches the workers can complete per simulated second (global capacity). */
  fetchesPerSecond: number;
  leaseSeconds: number;
  /** Called once per simulated hour. */
  onHour?: (hour: number, stats: FarmStats) => void;
  /** When set, fetched documents are relayed from the outbox, parsed, and ingested. */
  processing?: Omit<ProcessDeps, 'core'>;
}

export interface FarmStats {
  fetches: number;
  deferred: number;
  stale: number;
  /** Fetches later than their own interval after the due time. Must be zero. */
  missedDeadlines: { feedId: number; lateSeconds: number; intervalSeconds: number }[];
  worstLateSeconds: number;
  maxQueueLength: number;
  parsed: number;
  parseErrors: number;
  entriesCreated: number;
  entriesUpdated: number;
  rematched: number;
  reGuidDetected: number;
}

interface Pending {
  job: FetchJob;
  readyAtMs: number;
  priority: number;
}

/**
 * Runs the farm: every step the scheduler claims due feeds; queued jobs run in priority
 * order up to the workers' capacity; deferred jobs come back when their delay ends.
 * `dueAt` tracks when each feed was due and the interval it was due on, so lateness is
 * measured against the schedule the system itself chose.
 */
export async function runFarm(
  options: FarmOptions,
  dueAt: Map<number, { atMs: number; intervalSeconds: number }>,
): Promise<FarmStats> {
  const { core } = options;
  const stats: FarmStats = {
    fetches: 0,
    deferred: 0,
    stale: 0,
    missedDeadlines: [],
    worstLateSeconds: 0,
    maxQueueLength: 0,
    parsed: 0,
    parseErrors: 0,
    entriesCreated: 0,
    entriesUpdated: 0,
    rematched: 0,
    reGuidDetected: 0,
  };
  const queue: Pending[] = [];
  const startMs = core.clock.nowMs();
  const endMs = startMs + options.hours * 3600_000;
  const deps: FetchDeps = { ...options.deps, core, fetcher: options.fetcher };
  let nextHour = 1;

  const toJob = (c: ClaimedFeed): FetchJob => ({
    feedId: c.feedId,
    claimToken: c.claimToken,
    fetchUrl: c.fetchUrl,
    etag: c.etag,
    lastModified: c.lastModified,
    bodyHash: c.bodyHash,
    subscriberCount: c.subscriberCount,
  });

  while (core.clock.nowMs() < endMs) {
    const now = core.clock.nowMs();
    for (;;) {
      const claims = await claimDueFeeds(core, { limit: 2000, leaseSeconds: options.leaseSeconds });
      for (const c of claims) {
        queue.push({ job: toJob(c), readyAtMs: now, priority: c.readersActiveAt ? 1 : 5 });
      }
      if (claims.length < 2000) break;
    }
    stats.maxQueueLength = Math.max(stats.maxQueueLength, queue.length);

    queue.sort((a, b) => a.priority - b.priority || a.readyAtMs - b.readyAtMs);
    const capacity = options.fetchesPerSecond * options.stepSeconds;
    const ready: Pending[] = [];
    for (let i = 0; i < queue.length && ready.length < capacity;) {
      const item = queue[i];
      if (item && item.readyAtMs <= now) {
        ready.push(item);
        queue.splice(i, 1);
      } else i++;
    }

    // Jobs within a step run concurrently, as worker concurrency would.
    const results = await Promise.all(
      ready.map(async (item) => ({
        item,
        outcome: await runFetchJob(
          item.job,
          `farm-${String(item.job.feedId)}-${item.job.claimToken}`,
          deps,
        ),
      })),
    );
    for (const { item, outcome } of results) {
      if (outcome.status === 'deferred') {
        stats.deferred += 1;
        queue.push({ ...item, readyAtMs: now + outcome.delayMs });
        continue;
      }
      if (outcome.status === 'stale') {
        stats.stale += 1;
        continue;
      }
      stats.fetches += 1;
      const due = dueAt.get(item.job.feedId);
      if (due) {
        const lateSeconds = (now - due.atMs) / 1000;
        stats.worstLateSeconds = Math.max(stats.worstLateSeconds, lateSeconds);
        if (lateSeconds > due.intervalSeconds) {
          stats.missedDeadlines.push({
            feedId: item.job.feedId,
            lateSeconds,
            intervalSeconds: due.intervalSeconds,
          });
        }
      }
    }
    if (results.length > 0)
      await refreshDue(
        core,
        results.map((r) => r.item.job.feedId),
        dueAt,
      );

    if (options.processing) await processFetched(core, options.processing, stats);

    core.clock.advance(options.stepSeconds * 1000);
    if (core.clock.nowMs() >= startMs + nextHour * 3600_000) {
      options.onHour?.(nextHour, stats);
      nextHour += 1;
    }
  }
  return stats;
}

async function refreshDue(
  core: CoreContext,
  feedIds: number[],
  dueAt: Map<number, { atMs: number; intervalSeconds: number }>,
): Promise<void> {
  const rows = await core.db.query.feeds.findMany({
    columns: {
      id: true,
      nextFetchAt: true,
      intervalSeconds: true,
      healthState: true,
      claimToken: true,
    },
    where: (f, { inArray }) => inArray(f.id, feedIds),
  });
  for (const row of rows) {
    if (row.healthState === 'dead') dueAt.delete(row.id);
    else if (!row.claimToken)
      dueAt.set(row.id, { atMs: row.nextFetchAt.getTime(), intervalSeconds: row.intervalSeconds });
  }
}

/** The scheduler's relay plus the process worker, run inline for the farm. */
async function processFetched(
  core: CoreContext,
  processing: Omit<ProcessDeps, 'core'>,
  stats: FarmStats,
): Promise<void> {
  for (;;) {
    const relayed = await relayOutbox(
      core,
      { topics: [FEED_FETCHED_TOPIC], limit: 200 },
      async (messages) => {
        const outcomes = await Promise.all(
          messages.map((m) =>
            runProcessJob(processJobSchema.parse({ ...m.payload, outboxId: m.id }), {
              ...processing,
              core,
            }),
          ),
        );
        for (const outcome of outcomes) {
          if (outcome.status !== 'ingested') {
            stats.parseErrors += 1;
            continue;
          }
          stats.parsed += 1;
          stats.entriesCreated += outcome.stats.created;
          stats.entriesUpdated += outcome.stats.updated;
          stats.rematched += outcome.stats.rematched;
          if (outcome.stats.reGuidSuspected) stats.reGuidDetected += 1;
        }
      },
    );
    if (relayed < 200) return;
  }
}
