import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseFeed } from './parse';

/**
 * Golden corpus (ROADMAP Phase 4): every fixture is parsed and compared with its stored
 * result in fixtures/feeds/__golden__/. A changed result is a reviewable diff, never a
 * silent change. Every bug from a real feed adds a fixture here first (CLAUDE.md §7).
 * Update goldens deliberately: `pnpm --filter @colophon/feed-normalizer test -- -u`.
 */

const root = fileURLToPath(new URL('../../../fixtures/feeds/', import.meta.url));
// Far in the future, so real-world dates are kept as published; clamping of future dates is
// covered by the unit tests.
const fetchedAt = new Date('2030-01-01T00:00:00Z');

function listFixtures(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (name === '__golden__') continue;
    if (statSync(path).isDirectory()) out.push(...listFixtures(path));
    else if (/\.(xml|json|rdf|atom|rss)$/i.test(name)) out.push(path);
  }
  return out;
}

/** feedparser fixtures may declare an HTTP header in their leading comment. */
function declaredContentType(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 600).toString('latin1');
  return /^Header:\s*Content-type:\s*(.+)$/im.exec(head)?.[1]?.trim() ?? null;
}

const fixtures = listFixtures(root).map((path) => relative(root, path));

describe('golden feed corpus', () => {
  it('has at least 150 fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(150);
  });

  it.each(fixtures)('%s', async (fixture) => {
    const bytes = readFileSync(join(root, fixture));
    const result = parseFeed(bytes, {
      url: `https://fixtures.colophon.test/${fixture}`,
      contentType: declaredContentType(bytes),
      fetchedAt,
    });
    await expect(`${JSON.stringify(result, null, 2)}\n`).toMatchFileSnapshot(
      join(root, '__golden__', `${fixture}.json`),
    );
  });

  it('reads every real-world-shaped feed (handmade and gofeed samples) successfully', () => {
    const strict = fixtures.filter(
      (f) => f.startsWith('handmade/') || f.startsWith('third-party/gofeed/'),
    );
    const failures = strict.filter((f) => {
      const bytes = readFileSync(join(root, f));
      return !parseFeed(bytes, { url: `https://fixtures.colophon.test/${f}`, fetchedAt }).ok;
    });
    expect(failures).toEqual([]);
    expect(strict.length).toBeGreaterThanOrEqual(25);
  });
});
