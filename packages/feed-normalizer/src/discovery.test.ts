import { describe, expect, it } from 'vitest';
import { COMMON_FEED_PATHS, discoverFeeds } from './discovery';

describe('discoverFeeds', () => {
  it('finds advertised feeds, resolves them, and keeps page order', () => {
    const page = `<!doctype html><html><head>
      <link rel="stylesheet" href="/s.css">
      <link rel="alternate" type="application/rss+xml" title="Posts &amp; notes" href="/feed.xml">
      <link rel="alternate" type="application/atom+xml" href="https://site.example/atom.xml">
      <link rel="alternate" type="application/feed+json" href="feed.json">
      <link rel="alternate" type="application/rss+xml" href="/feed.xml">
      <link rel="alternate" hreflang="fr" href="/fr/">
      </head><body><a href="/rss">RSS</a></body></html>`;
    expect(discoverFeeds(page, 'https://site.example/blog/')).toEqual([
      { url: 'https://site.example/feed.xml', title: 'Posts & notes', type: 'rss' },
      { url: 'https://site.example/atom.xml', title: null, type: 'atom' },
      { url: 'https://site.example/blog/feed.json', title: null, type: 'json' },
    ]);
  });

  it('honours <base href> and rel="feed", and ignores unsafe schemes', () => {
    const page = `<html><head><base href="https://cdn.example/root/"><link rel="feed" href="f.xml">
      <link rel="alternate" type="application/rss+xml" href="javascript:alert(1)"></head></html>`;
    expect(discoverFeeds(page, 'https://site.example/')).toEqual([
      { url: 'https://cdn.example/root/f.xml', title: null, type: 'unknown' },
    ]);
  });

  it('returns nothing for pages without feeds and offers common paths instead', () => {
    expect(discoverFeeds('<html><body>hi</body></html>', 'https://x.example/')).toEqual([]);
    expect(COMMON_FEED_PATHS[0]).toBe('/feed');
  });
});
