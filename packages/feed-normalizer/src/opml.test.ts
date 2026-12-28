import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseOpml, writeOpml, type OpmlExport } from './opml';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../fixtures/opml/${name}`, import.meta.url));

const ok = (name: string) => {
  const result = parseOpml(fixture(name));
  if (!result.ok) throw new Error(result.message);
  return result;
};

describe('parseOpml', () => {
  it('reads a Feedly export, folders included', () => {
    const result = ok('feedly.opml');
    expect(result.title).toBe('Ada subscriptions in feedly Cloud');
    expect(result.feeds).toEqual([
      {
        title: 'Example Engineering',
        xmlUrl: 'https://engineering.example.com/feed.xml',
        htmlUrl: 'https://engineering.example.com/',
        folders: ['Tech'],
      },
      {
        title: 'Rust Weekly',
        xmlUrl: 'https://rust-weekly.example.org/rss',
        htmlUrl: 'https://rust-weekly.example.org',
        folders: ['Tech'],
      },
      {
        title: 'Type & Layout',
        xmlUrl: 'https://type.example.net/atom.xml',
        htmlUrl: 'https://type.example.net/',
        folders: ['Design'],
      },
    ]);
  });

  it('reads Inoreader and NetNewsWire exports, with feeds outside folders', () => {
    expect(ok('inoreader.opml').feeds.map((f) => [f.title, f.folders])).toEqual([
      ['World Desk', ['News']],
      ['Personal blog', []],
      ['Changelog', []],
    ]);
    expect(ok('netnewswire.opml').feeds.map((f) => [f.title, f.xmlUrl, f.folders])).toEqual([
      ['Swift Notes', 'https://swift.example.com/feed.rss', ['Apple']],
      ['Daring Example', 'https://daring.example.net/feeds/main', []],
    ]);
  });

  it('reads podcast apps that put the feed address in url', () => {
    expect(ok('podcasts.opml').feeds.map((f) => f.xmlUrl)).toEqual([
      'https://podcast.example.fm/show.xml',
      'https://radio.example.fm/feed',
    ]);
  });

  it('copes with a messy file without expanding anything it shouldn’t', () => {
    const result = ok('messy.opml');
    expect(result.title).toBe('My feeds');
    expect(result.feeds).toEqual([
      {
        title: 'Lowercase attrs',
        xmlUrl: 'https://lower.example.com/rss',
        htmlUrl: null,
        folders: [],
      },
      {
        title: 'Flat but foldered',
        xmlUrl: 'https://flat.example.com/feed',
        htmlUrl: null,
        folders: ['Science', 'Space'],
      },
      { title: 'Site only', xmlUrl: null, htmlUrl: 'https://siteonly.example.org/', folders: [] },
      { title: 'Link type', xmlUrl: null, htmlUrl: 'https://linktype.example.org/', folders: [] },
      {
        title: 'Deep feed',
        xmlUrl: 'https://deep.example.com/rss',
        htmlUrl: null,
        folders: ['A', 'B / C'],
      },
      {
        title: 'Entities &boom; © é',
        xmlUrl: 'https://entities.example.com/rss?a=1&b=2',
        htmlUrl: null,
        folders: [],
      },
      { title: null, xmlUrl: 'https://untitled.example.com/feed', htmlUrl: null, folders: [] },
      {
        title: 'Inside unclosed',
        xmlUrl: 'https://unclosed.example.com/rss',
        htmlUrl: null,
        folders: ['Unclosed'],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('BOOM');
  });

  it('says plainly when a file is not OPML', () => {
    expect(parseOpml('')).toEqual({ ok: false, message: 'This file is empty or isn’t XML.' });
    expect(parseOpml('<rss><channel/></rss>')).toEqual({
      ok: false,
      message: 'This file isn’t an OPML file.',
    });
    expect(parseOpml(`<opml>${'<outline>'.repeat(2000)}</opml>`)).toMatchObject({ ok: false });
  });

  it('never throws, whatever it is given', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.uint8Array({ maxLength: 512 })), (input) => {
        const result = parseOpml(input);
        expect(typeof result.ok).toBe('boolean');
      }),
      { numRuns: 2000 },
    );
  });
});

describe('writeOpml', () => {
  const doc: OpmlExport = {
    title: 'Colophon subscriptions',
    createdAt: new Date('2026-12-22T10:00:00Z'),
    feeds: [
      {
        title: 'Loose <feed> & "quotes"',
        xmlUrl: 'https://loose.example.com/rss?a=1&b=2',
        htmlUrl: null,
      },
    ],
    folders: [
      {
        title: 'Tech',
        feeds: [
          {
            title: 'Rust\u0001 Weekly',
            xmlUrl: 'https://rust.example.org/rss',
            htmlUrl: 'https://rust.example.org/',
          },
        ],
        folders: [
          {
            title: 'Async',
            feeds: [{ title: 'Tokio', xmlUrl: 'https://tokio.example.rs/feed', htmlUrl: null }],
            folders: [],
          },
        ],
      },
    ],
  };

  it('round-trips through the reader: folders, subfolders, names and addresses', () => {
    const written = writeOpml(doc);
    expect(written).toContain('<dateCreated>Tue, 22 Dec 2026 10:00:00 GMT</dateCreated>');
    const back = parseOpml(written);
    expect(back).toEqual({
      ok: true,
      title: 'Colophon subscriptions',
      feeds: [
        {
          title: 'Tokio',
          xmlUrl: 'https://tokio.example.rs/feed',
          htmlUrl: null,
          folders: ['Tech', 'Async'],
        },
        {
          title: 'Rust Weekly',
          xmlUrl: 'https://rust.example.org/rss',
          htmlUrl: 'https://rust.example.org/',
          folders: ['Tech'],
        },
        {
          title: 'Loose <feed> & "quotes"',
          xmlUrl: 'https://loose.example.com/rss?a=1&b=2',
          htmlUrl: null,
          folders: [],
        },
      ],
    });
  });

  it('round-trips any names (property)', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 40 }), { minLength: 1, maxLength: 5 }),
        (names) => {
          const usable = names
            .map((n) =>
              n
                // eslint-disable-next-line no-control-regex -- the same characters the writer drops
                .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
                .replace(/\s+/g, ' ')
                .trim(),
            )
            .filter((n) => n !== '');
          fc.pre(usable.length > 0);
          const feeds = usable.map((title, i) => ({
            title,
            xmlUrl: `https://f${String(i)}.example.com/rss`,
            htmlUrl: null,
          }));
          const back = parseOpml(
            writeOpml({ title: 'x', createdAt: new Date(0), feeds, folders: [] }),
          );
          expect(back.ok && back.feeds.map((f) => f.title)).toEqual(usable);
        },
      ),
      { numRuns: 500 },
    );
  });
});
