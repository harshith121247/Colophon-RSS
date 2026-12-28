/**
 * Places that offer a feed for any word, so a search never ends in nothing. They are ordinary
 * feed addresses: following one is the same as pasting it. Reddit is missing because it ended
 * its feeds on 13 November 2026.
 */
export interface Place {
  /** What the feed is called once followed. */
  title: string;
  name: string;
  about: string;
  url: string;
}

export function aroundTheWeb(text: string): Place[] {
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}_-]/gu, ''))
    .filter(Boolean);
  if (words.length === 0) return [];
  const said = words.join(' ');
  const Said = said.charAt(0).toUpperCase() + said.slice(1);
  const q = encodeURIComponent(said);
  return [
    {
      title: `${Said}: latest news`,
      name: `News about ${said}`,
      about: 'From many newspapers, through Google News',
      url: `https://news.google.com/rss/search?q=${q}`,
    },
    {
      title: `${Said} on Medium`,
      name: `${Said} on Medium`,
      about: 'Personal articles and guides',
      url: `https://medium.com/feed/tag/${encodeURIComponent(words.join('-'))}`,
    },
    {
      title: `${Said} on Hacker News`,
      name: `${Said} on Hacker News`,
      about: 'Links chosen by programmers',
      url: `https://hnrss.org/newest?q=${q}`,
    },
  ];
}
