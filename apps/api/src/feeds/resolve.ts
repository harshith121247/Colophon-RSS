/**
 * Feed discovery for the API: the shared resolver (`@colophon/feed-normalizer`) over the
 * safe fetcher, with its plain-words failures turned into `invalid` errors.
 */
import { DomainError } from '@colophon/core';
import type { Clock } from '@colophon/contracts';
import {
  createFeedResolver as createSharedResolver,
  type FeedFetcher,
  type FoundFeed,
} from '@colophon/feed-normalizer';

export type Resolution =
  { kind: 'feed'; feed: FoundFeed } | { kind: 'choices'; feeds: FoundFeed[] };

export interface Resolver {
  resolve(input: string): Promise<Resolution>;
}

export function createFeedResolver(deps: { fetcher: FeedFetcher; clock: Clock }): Resolver {
  const shared = createSharedResolver(deps);
  return {
    async resolve(input) {
      const result = await shared.resolve(input);
      if (result.kind === 'error') throw new DomainError('invalid', result.message);
      return result;
    },
  };
}
