import { describe, expect, it } from 'vitest';
import { aroundTheWeb } from './around-the-web';

const urls = (text: string) => aroundTheWeb(text).map((p) => p.url);

describe('places with a feed for any word', () => {
  it('offers news, Medium and Hacker News', () => {
    expect(urls('Robotics')).toEqual([
      'https://news.google.com/rss/search?q=robotics',
      'https://medium.com/feed/tag/robotics',
      'https://hnrss.org/newest?q=robotics',
    ]);
  });

  it('writes several words the way each place does', () => {
    expect(urls('machine  Learning')).toEqual([
      'https://news.google.com/rss/search?q=machine%20learning',
      'https://medium.com/feed/tag/machine-learning',
      'https://hnrss.org/newest?q=machine%20learning',
    ]);
  });

  it('keeps other alphabets, and never builds a strange address', () => {
    expect(urls('రోబోట్')).toHaveLength(3);
    expect(urls('!!! ??')).toEqual([]);
    for (const url of urls('a/../b?x=1&y #z')) {
      const { host, pathname } = new URL(url);
      expect(host).toMatch(/^(news\.google|medium)\.com$|^hnrss\.org$/);
      expect(pathname).not.toContain('..');
    }
  });
});
