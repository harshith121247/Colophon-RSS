import { describe, expect, it } from 'vitest';
import { politenessKey } from './politeness';

describe('politenessKey', () => {
  it.each([
    ['https://blog.example.com/feed', 'example.com'],
    ['https://www.example.com/rss', 'example.com'],
    ['https://news.bbc.co.uk/rss.xml', 'bbc.co.uk'],
    ['https://a.b.example.com.au/feed', 'example.com.au'],
    ['https://EXAMPLE.com./feed', 'example.com'],
  ])('groups %s under its registrable domain %s', (url, key) => {
    expect(politenessKey(url)).toEqual({ key, tier: 'domain' });
  });

  it.each([
    ['https://alice.substack.com/feed', 'substack.com'],
    ['https://bob.substack.com/feed', 'substack.com'],
    ['https://medium.com/feed/@carol', 'medium.com'],
    ['https://dave.blogspot.com/feeds/posts/default', 'blogspot.com'],
    ['https://erin.github.io/feed.xml', 'github.io'],
    ['https://feeds.feedburner.com/someblog', 'feedburner.com'],
  ])('puts %s in the shared %s bucket', (url, key) => {
    expect(politenessKey(url)).toEqual({ key, tier: 'shared-host' });
  });

  it('falls back to the host for IP addresses and to the input for garbage', () => {
    expect(politenessKey('http://93.184.216.34/feed')).toEqual({
      key: '93.184.216.34',
      tier: 'domain',
    });
    expect(politenessKey('http://[2606:4700::1]/feed')).toEqual({
      key: '2606:4700::1',
      tier: 'domain',
    });
    expect(politenessKey('not a url').tier).toBe('domain');
  });
});
