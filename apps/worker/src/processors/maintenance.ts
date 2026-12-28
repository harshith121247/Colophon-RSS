import { CATALOG, JOBS } from '@colophon/contracts';
import {
  cleanUp,
  keepFeedsReady,
  mergeDuplicateFeeds,
  refreshFeedAudience,
  rollUpReading,
  scheduleOldSaved,
  type CleanUpResult,
  type CoreContext,
  type Retention,
} from '@colophon/core';
import type { Logger } from '@colophon/observability';
import { retentionCutoffDay, type RawPayloadStore } from '../storage/raw-payloads';
import {
  queueReprocessing,
  type ReprocessOptions,
  type ReprocessQueues,
  type ReprocessResult,
} from './reprocess';
import { findSiteIcons, type SiteIconDeps, type SiteIconTotals } from './site-icons';
import { UnknownJobError } from './system';

export interface MaintenanceDeps {
  core: CoreContext;
  store: RawPayloadStore;
  /** Article page snapshots, pruned on the same schedule as raw payloads. */
  snapshots?: RawPayloadStore;
  /** Deletes proxied images cached before the cutoff (the API refetches on demand). */
  pruneImages?: { cacheDays: number; deleteOlderThan: (cutoff: Date) => Promise<number> };
  rawRetentionDays: number;
  logger: Logger;
  /** How long things are kept; absent where the clean-up doesn't run. */
  retention?: Retention;
  /** Checks the server and tells an admin; returns how many things are wrong. */
  checkHealth?: () => Promise<number>;
  /** Queues for the reprocess sweep; absent where the sweep doesn't run. */
  reprocess?: { queues: ReprocessQueues; options: ReprocessOptions };
  /** What looking up website icons needs; absent where it doesn't run. */
  siteIcons?: Omit<SiteIconDeps, 'core' | 'logger'>;
}

export type MaintenanceResult =
  | { job: 'refresh-audience'; feedsUpdated: number }
  | { job: 'prune-raw-payloads'; deleted: number; cutoffDay: string }
  | ({ job: 'reprocess-content' } & ReprocessResult)
  | { job: 'merge-duplicate-feeds'; merged: number; subscriptionsMoved: number }
  | ({ job: 'find-site-icons' } & SiteIconTotals)
  | { job: 'keep-catalog-ready'; created: number }
  | { job: 'roll-up-reading'; subscriptions: number; ms: number }
  | { job: 'schedule-old-saved'; scheduled: number }
  | ({ job: 'clean-up' } & CleanUpResult)
  | { job: 'check-health'; open: number };

const CATALOG_FEEDS = CATALOG.flatMap((topic) => topic.sites.map((site) => site.feedUrl));

/** Processor for the `maintenance` queue (runs on a schedule; see main.ts). */
export async function runMaintenanceJob(
  name: string,
  deps: MaintenanceDeps,
): Promise<MaintenanceResult> {
  switch (name) {
    case JOBS.maintenance.refreshAudience: {
      const feedsUpdated = await refreshFeedAudience(deps.core);
      deps.logger.info({ feedsUpdated }, 'feed audience refreshed');
      return { job: 'refresh-audience', feedsUpdated };
    }
    case JOBS.maintenance.pruneRawPayloads: {
      const cutoffDay = retentionCutoffDay(deps.core.clock.now(), deps.rawRetentionDays);
      const now = deps.core.clock.nowMs();
      const deleted =
        (await deps.store.deleteDaysBefore(cutoffDay)) +
        (deps.snapshots ? await deps.snapshots.deleteDaysBefore(cutoffDay) : 0) +
        (deps.pruneImages
          ? await deps.pruneImages.deleteOlderThan(
              new Date(now - deps.pruneImages.cacheDays * 86_400_000),
            )
          : 0);
      deps.logger.info(
        { deleted, cutoffDay },
        'old raw payloads, snapshots, and cached images pruned',
      );
      return { job: 'prune-raw-payloads', deleted, cutoffDay };
    }
    case JOBS.maintenance.mergeDuplicateFeeds: {
      const result = await mergeDuplicateFeeds(deps.core);
      if (result.merged > 0) deps.logger.info(result, 'duplicate feeds merged');
      return { job: 'merge-duplicate-feeds', ...result };
    }
    case JOBS.maintenance.reprocessContent: {
      if (!deps.reprocess) throw new UnknownJobError('Reprocessing is not configured');
      const result = await queueReprocessing(
        deps.core,
        deps.reprocess.queues,
        deps.reprocess.options,
      );
      if (result.contentEntries || result.extractJobs)
        deps.logger.info(result, 'reprocessing queued');
      return { job: 'reprocess-content', ...result };
    }
    case JOBS.maintenance.findSiteIcons: {
      if (!deps.siteIcons) throw new UnknownJobError('Website icons are not configured');
      const totals = await findSiteIcons({
        offered: CATALOG_FEEDS,
        ...deps.siteIcons,
        core: deps.core,
        logger: deps.logger,
      });
      if (Object.values(totals).some((n) => n > 0))
        deps.logger.info(totals, 'website icons checked');
      return { job: 'find-site-icons', ...totals };
    }
    case JOBS.maintenance.keepCatalogReady: {
      const created = await keepFeedsReady(deps.core, CATALOG_FEEDS);
      if (created > 0) deps.logger.info({ created }, 'catalog feeds added');
      return { job: 'keep-catalog-ready', created };
    }
    case JOBS.maintenance.rollUpReading: {
      const started = performance.now();
      const subscriptions = await rollUpReading(deps.core);
      const ms = Math.round(performance.now() - started);
      deps.logger.info({ subscriptions, ms }, 'reading counted');
      return { job: 'roll-up-reading', subscriptions, ms };
    }
    case JOBS.maintenance.scheduleOldSaved: {
      const scheduled = await scheduleOldSaved(deps.core);
      if (scheduled > 0) deps.logger.info({ scheduled }, 'saved articles given a date');
      return { job: 'schedule-old-saved', scheduled };
    }
    case JOBS.maintenance.cleanUp: {
      if (!deps.retention) throw new UnknownJobError('The clean-up is not configured');
      const result = await cleanUp(deps.core, deps.retention);
      deps.logger.info(result, 'old data cleaned up');
      return { job: 'clean-up', ...result };
    }
    case JOBS.maintenance.checkHealth: {
      if (!deps.checkHealth) throw new UnknownJobError('Health checks are not configured');
      const open = await deps.checkHealth();
      if (open > 0) deps.logger.warn({ open }, 'something needs a look');
      return { job: 'check-health', open };
    }
    default:
      throw new UnknownJobError(`Unknown maintenance job: ${name}`);
  }
}
