import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseFeed } from './parse';
import { normalizedFeedSchema } from './schema';

const fetchedAt = new Date('2026-06-01T12:00:00Z');

const SEEDS = [
  `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T &amp; U</title><link>https://a.example/</link><item><title>One</title><link>/1</link><guid>g1</guid><pubDate>Mon, 01 Jun 2026 08:00:00 GMT</pubDate><description>&lt;p&gt;x&lt;/p&gt;</description><content:encoded><![CDATA[<p>y</p>]]></content:encoded><enclosure url="/e.mp3" length="9" type="audio/mpeg"/></item></channel></rss>`,
  `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://b.example/"><title type="html">A &lt;b&gt;B&lt;/b&gt;</title><entry><id>e1</id><title>E</title><link href="p/1"/><updated>2026-05-01T00:00:00Z</updated><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>z</p></div></content></entry></feed>`,
  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>R</title></channel><item rdf:about="https://c.example/1"><title>I</title><link>https://c.example/1</link></item></rdf:RDF>`,
  JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: 'J',
    items: [
      {
        id: '1',
        url: 'https://d.example/1',
        content_html: '<p>j</p>',
        date_published: '2026-01-01T00:00:00Z',
      },
    ],
  }),
];

/** Random edits: delete, insert, duplicate, or truncate pieces of a valid feed. */
const mangled = fc
  .tuple(
    fc.constantFrom(...SEEDS),
    fc.array(
      fc.record({
        kind: fc.constantFrom('delete', 'insert', 'duplicate', 'truncate'),
        at: fc.nat(),
        len: fc.integer({ min: 1, max: 40 }),
        junk: fc.string({
          unit: fc.constantFrom(
            '<',
            '>',
            '&',
            ';',
            '"',
            "'",
            '/',
            '!',
            '[',
            ']',
            '{',
            '}',
            ':',
            'a',
            '#',
            '\u0000',
            '\uFFFD',
            ' ',
          ),
        }),
      }),
      { maxLength: 8 },
    ),
  )
  .map(([seed, edits]) => {
    let s = seed;
    for (const e of edits) {
      const at = e.at % (s.length + 1);
      if (e.kind === 'delete') s = s.slice(0, at) + s.slice(at + e.len);
      else if (e.kind === 'insert') s = s.slice(0, at) + e.junk + s.slice(at);
      else if (e.kind === 'duplicate')
        s = s.slice(0, at) + s.slice(at, at + e.len).repeat(3) + s.slice(at);
      else s = s.slice(0, at);
    }
    return s;
  });

function check(input: string | Uint8Array, contentType?: string) {
  const result = parseFeed(input, { url: 'https://feeds.example/x', contentType, fetchedAt });
  if (result.ok) {
    // Valid output, and nothing dated after the fetch.
    expect(normalizedFeedSchema.safeParse(result.feed).success).toBe(true);
    for (const e of result.feed.entries) {
      if (e.publishedAt)
        expect(Date.parse(e.publishedAt)).toBeLessThanOrEqual(fetchedAt.getTime() + 10 * 60_000);
      expect(new Set(result.feed.entries.map((x) => x.identityKey)).size).toBeGreaterThan(0);
    }
  } else {
    expect(result.error.code).toBe('parse');
  }
}

describe('parser invariants (property tests)', () => {
  it('never throws and always returns valid output on arbitrary bytes', async () => {
    await fc.assert(
      fc.property(
        fc.uint8Array({ maxLength: 2000 }),
        fc.constantFrom(
          undefined,
          'text/xml; charset=shift_jis',
          'application/json',
          'text/html; charset=utf-16',
        ),
        (bytes, ct) => {
          check(bytes, ct);
        },
      ),
      { numRuns: 2000 },
    );
  }, 120_000);

  it('never throws on arbitrary text', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 2000 }), (s) => {
        check(s);
      }),
      { numRuns: 2000 },
    );
  }, 120_000);

  it('never throws and always returns valid output on randomly mangled feeds', async () => {
    await fc.assert(
      fc.property(mangled, (s) => {
        check(s);
      }),
      { numRuns: 3000 },
    );
  }, 120_000);

  it('is deterministic: the same bytes always give the same result', async () => {
    await fc.assert(
      fc.property(mangled, (s) => {
        expect(parseFeed(s, { url: 'https://x.example/', fetchedAt })).toEqual(
          parseFeed(s, { url: 'https://x.example/', fetchedAt }),
        );
      }),
      { numRuns: 300 },
    );
  }, 120_000);
});
