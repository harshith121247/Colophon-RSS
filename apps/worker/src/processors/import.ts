import { importJobSchema, type LiveNotice } from '@colophon/contracts';
import { failImport, runImport, type CoreContext, type ImportResolver } from '@colophon/core';
import type { FeedResolver } from '@colophon/feed-normalizer';
import type { Logger } from '@colophon/observability';
import type { Job } from 'bullmq';

export interface ImportDeps {
  core: CoreContext;
  logger: Logger;
  /** Discovery for lines that give only a website (the shared resolver over the safe fetcher). */
  resolver: FeedResolver;
  announce?: (notice: LiveNotice) => Promise<void>;
}

/** Site-only lines: the first feed a site offers is the one its owner put first. */
export function importResolver(resolver: FeedResolver): ImportResolver {
  return async (site) => {
    const found = await resolver.resolve(site);
    if (found.kind === 'error') return { error: found.message };
    const feed = found.kind === 'feed' ? found.feed : found.feeds[0];
    return feed ? { url: feed.url } : { error: 'We couldn’t find a feed at that address.' };
  };
}

/** Processor for the `import` queue. Resumable; marks the import failed on the last attempt. */
export function importProcessor(deps: ImportDeps) {
  const resolve = importResolver(deps.resolver);
  return async (job: Job) => {
    const { importId } = importJobSchema.parse(job.data);
    const announce = async (notice: LiveNotice) => {
      await deps.announce?.(notice).catch((err: unknown) => {
        deps.logger.warn({ err, importId }, 'live update not published');
      });
    };
    try {
      const done = await runImport(deps.core, importId, {
        resolve,
        onProgress: (p) => announce({ type: 'import', ...p }),
      });
      deps.logger.info(
        { importId, jobId: job.id, added: done?.added, failed: done?.failed },
        'import finished',
      );
      return done;
    } catch (err) {
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 >= attempts) await failImport(deps.core, importId);
      throw err;
    }
  };
}
