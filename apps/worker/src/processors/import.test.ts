import type { FeedResolver, Resolution } from '@colophon/feed-normalizer';
import { describe, expect, it } from 'vitest';
import { importResolver } from './import';

const answering = (r: Resolution): FeedResolver => ({ resolve: () => Promise.resolve(r) });

describe('import resolver', () => {
  it('takes the feed a site offers, or the first of several', async () => {
    expect(
      await importResolver(
        answering({ kind: 'feed', feed: { url: 'https://a.test/rss', title: null } }),
      )('https://a.test/'),
    ).toEqual({ url: 'https://a.test/rss' });
    expect(
      await importResolver(
        answering({
          kind: 'choices',
          feeds: [
            { url: 'https://a.test/posts', title: 'Posts' },
            { url: 'https://a.test/comments', title: 'Comments' },
          ],
        }),
      )('https://a.test/'),
    ).toEqual({ url: 'https://a.test/posts' });
  });

  it('passes on the reason a site has no feed', async () => {
    expect(
      await importResolver(
        answering({ kind: 'error', message: 'We couldn’t reach that address.' }),
      )('https://x.test/'),
    ).toEqual({
      error: 'We couldn’t reach that address.',
    });
  });
});
