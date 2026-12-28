import { describe, expect, it } from 'vitest';
import { CATALOG, FEATURED_TOPICS, TOPIC_GROUPS, TOPIC_WORDS } from './catalog';

describe('the catalog', () => {
  const sites = CATALOG.flatMap((t) => t.sites);

  it('has unique ids and addresses, all over https, each with a few words', () => {
    expect(new Set(sites.map((s) => s.id)).size).toBe(sites.length);
    expect(new Set(sites.map((s) => s.feedUrl)).size).toBe(sites.length);
    expect(new Set(CATALOG.map((t) => t.id)).size).toBe(CATALOG.length);
    for (const id of FEATURED_TOPICS) expect(CATALOG.map((t) => t.id)).toContain(id);
    expect(Object.keys(TOPIC_WORDS).sort()).toEqual(CATALOG.map((t) => t.id).sort());
    // Every topic can be found on the page, and none is named that doesn't exist.
    const placed = [...FEATURED_TOPICS, ...TOPIC_GROUPS.flatMap((g) => g.topics)];
    expect([...placed].sort()).toEqual(CATALOG.map((t) => t.id).sort());
    for (const s of sites) {
      expect(new URL(s.feedUrl).protocol).toBe('https:');
      expect(s.about.length).toBeGreaterThan(3);
      expect(s.about.length).toBeLessThan(45);
    }
  });
});
