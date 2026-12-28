import { describe, expect, it } from 'vitest';
import { decodeFeedBytes } from './encoding';
import { parseFeed } from './parse';
import { LIMITS, type NormalizedFeed, type ParseResult } from './schema';
import { canonicalUrl } from './urls';

const fetchedAt = new Date('2026-06-01T12:00:00Z');
const URL_ = 'https://blog.example.com/feed.xml';

function ok(result: ParseResult): NormalizedFeed {
  if (!result.ok) throw new Error(`expected a feed, got ${JSON.stringify(result.error)}`);
  return result.feed;
}
const parse = (xml: string | Uint8Array, contentType?: string) =>
  parseFeed(xml, { url: URL_, contentType, fetchedAt });

const rss = (items: string, channel = '') => `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>Example Blog</title><link>https://blog.example.com/</link><description>Notes</description>${channel}${items}</channel></rss>`;

describe('RSS 2.0', () => {
  it('reads channel metadata and items', () => {
    const feed = ok(
      parse(
        rss(
          `<item><title>Hello</title><link>/posts/1?utm_source=rss</link><guid isPermaLink="false">post-1</guid>
          <pubDate>Mon, 01 Jun 2026 08:00:00 +0000</pubDate><dc:creator>Ada</dc:creator>
          <description>&lt;p&gt;Short&lt;/p&gt;</description>
          <content:encoded><![CDATA[<p>Full <b>text</b> &amp; more</p>]]></content:encoded>
          <enclosure url="/a.mp3" type="audio/mpeg" length="1234"/></item>`,
          '<language>en-us</language><ttl>60</ttl><image><url>/icon.png</url></image>',
        ),
      ),
    );
    expect(feed).toMatchObject({
      format: 'rss',
      title: 'Example Blog',
      siteUrl: 'https://blog.example.com/',
      lang: 'en-us',
      iconUrl: 'https://blog.example.com/icon.png',
      updatePeriodSeconds: 3600,
    });
    expect(feed.entries).toEqual([
      {
        identityKey: 'g:post-1',
        guid: 'post-1',
        url: 'https://blog.example.com/posts/1?utm_source=rss',
        canonicalUrl: 'https://blog.example.com/posts/1',
        title: 'Hello',
        author: 'Ada',
        publishedAt: '2026-06-01T08:00:00.000Z',
        updatedAt: null,
        publishedAtEstimated: false,
        summaryHtml: '<p>Short</p>',
        // CDATA is verbatim: the &amp; stays an HTML entity, not a decoded "&".
        contentHtml: '<p>Full <b>text</b> &amp; more</p>',
        enclosures: [
          {
            url: 'https://blog.example.com/a.mp3',
            mimeType: 'audio/mpeg',
            lengthBytes: 1234,
            durationSeconds: null,
          },
        ],
      },
    ]);
  });

  it('decodes HTML entities XML forbids, and double-escaped titles', () => {
    // Titles are plain text, so a non-breaking space becomes an ordinary one.
    const feed = ok(
      parse(rss('<item><title>Q&amp;amp;A&nbsp;time &#8212; ok</title><guid>x</guid></item>')),
    );
    expect(feed.entries[0]?.title).toBe('Q&A time \u2014 ok');
  });

  it('uses a permalink GUID as the link and falls back through identity rules', () => {
    const feed = ok(
      parse(
        rss(`<item><title>A</title><guid>https://blog.example.com/a</guid></item>
             <item><title>B</title><link>https://blog.example.com/b#top</link></item>
             <item><title>C</title><pubDate>Sun, 31 May 2026 00:00:00 GMT</pubDate></item>`),
      ),
    );
    expect(feed.entries.map((e) => e.url)).toEqual([
      'https://blog.example.com/a',
      'https://blog.example.com/b#top',
      null,
    ]);
    expect(feed.entries[0]?.identityKey).toBe('g:https://blog.example.com/a');
    expect(feed.entries[1]?.identityKey).toBe('u:https://blog.example.com/b');
    expect(feed.entries[2]?.identityKey).toMatch(/^h:[0-9a-f]{32}$/);
  });

  it('clamps future dates and marks missing ones as estimated', () => {
    const feed = ok(
      parse(
        rss(`<item><guid>f</guid><title>Future</title><pubDate>Fri, 01 Jan 2038 00:00:00 GMT</pubDate></item>
             <item><guid>n</guid><title>No date</title></item>`),
      ),
    );
    expect(feed.entries[0]).toMatchObject({
      publishedAt: fetchedAt.toISOString(),
      publishedAtEstimated: true,
    });
    expect(feed.entries[1]).toMatchObject({ publishedAt: null, publishedAtEstimated: true });
  });

  it('reads sy:updatePeriod when there is no ttl, and podcast details', () => {
    const feed = ok(
      parse(`<rss version="2.0" xmlns:sy="http://purl.org/rss/1.0/modules/syndication/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
        <channel><title>Pod</title><sy:updatePeriod>daily</sy:updatePeriod><sy:updateFrequency>2</sy:updateFrequency>
        <itunes:image href="https://cdn.example/art.jpg"/>
        <item><guid>e1</guid><title>Ep 1</title><itunes:duration>1:02:03</itunes:duration>
        <enclosure url="https://cdn.example/e1.mp3" type="audio/mpeg" length="999"/></item></channel></rss>`),
    );
    expect(feed.updatePeriodSeconds).toBe(43_200);
    expect(feed.iconUrl).toBe('https://cdn.example/art.jpg');
    expect(feed.entries[0]?.enclosures[0]?.durationSeconds).toBe(3723);
  });

  it('caps the number of entries', () => {
    const items = Array.from(
      { length: LIMITS.maxEntries + 50 },
      (_, i) => `<item><guid>${String(i)}</guid><title>t</title></item>`,
    ).join('');
    expect(ok(parse(rss(items))).entries).toHaveLength(LIMITS.maxEntries);
  });
});

describe('RSS 1.0 (RDF)', () => {
  it('reads items that sit beside the channel', () => {
    const feed = ok(
      parse(`<?xml version="1.0"?>
        <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel rdf:about="https://old.example/"><title>Old</title><link>https://old.example/</link></channel>
          <item rdf:about="https://old.example/1"><title>One</title><link>https://old.example/1</link><dc:date>2026-05-01T10:00:00Z</dc:date></item>
        </rdf:RDF>`),
    );
    expect(feed).toMatchObject({ format: 'rdf', title: 'Old' });
    expect(feed.entries[0]).toMatchObject({
      title: 'One',
      url: 'https://old.example/1',
      publishedAt: '2026-05-01T10:00:00.000Z',
    });
  });
});

describe('Atom', () => {
  it('reads Atom 1.0 with xml:base, xhtml content, and html titles', () => {
    const feed = ok(
      parse(`<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom" xml:lang="fr" xml:base="https://site.example/blog/">
          <title type="html">Le &lt;em&gt;Blog&lt;/em&gt;</title>
          <link href="https://site.example/blog/"/><link rel="self" href="/feed.atom"/>
          <author><name>Zoé</name></author><icon>/favicon.ico</icon>
          <entry>
            <id>tag:site.example,2026:1</id><title>Un</title>
            <link rel="alternate" type="text/html" href="posts/1"/>
            <link rel="enclosure" href="files/a.pdf" type="application/pdf" length="10"/>
            <published>2026-05-30T09:00:00+02:00</published><updated>2026-05-31T09:00:00Z</updated>
            <summary>Plain &amp; simple</summary>
            <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hi <a href="/x">there</a></p></div></content>
          </entry>
        </feed>`),
    );
    expect(feed).toMatchObject({
      format: 'atom',
      title: 'Le Blog',
      lang: 'fr',
      siteUrl: 'https://site.example/blog/',
      iconUrl: 'https://site.example/favicon.ico',
    });
    expect(feed.entries[0]).toMatchObject({
      identityKey: 'g:tag:site.example,2026:1',
      url: 'https://site.example/blog/posts/1',
      author: 'Zoé',
      publishedAt: '2026-05-30T07:00:00.000Z',
      updatedAt: '2026-05-31T09:00:00.000Z',
      summaryHtml: 'Plain &amp; simple',
      contentHtml: '<p>Hi <a href="https://site.example/x">there</a></p>',
      enclosures: [
        {
          url: 'https://site.example/blog/files/a.pdf',
          mimeType: 'application/pdf',
          lengthBytes: 10,
          durationSeconds: null,
        },
      ],
    });
  });

  it('reads Atom 0.3 escaped content and issued/modified dates', () => {
    const feed = ok(
      parse(`<feed version="0.3" xmlns="http://purl.org/atom/ns#"><title>Old Atom</title>
        <entry><id>urn:1</id><title>T</title><link rel="alternate" type="text/html" href="https://a.example/1"/>
        <issued>2005-01-01T00:00:00Z</issued><content type="text/html" mode="escaped">&lt;p&gt;hi&lt;/p&gt;</content></entry></feed>`),
    );
    expect(feed.entries[0]).toMatchObject({
      contentHtml: '<p>hi</p>',
      publishedAt: '2005-01-01T00:00:00.000Z',
    });
  });
});

describe('JSON Feed', () => {
  it('reads 1.1 items, attachments, and plain-text content', () => {
    const feed = ok(
      parse(
        JSON.stringify({
          version: 'https://jsonfeed.org/version/1.1',
          title: 'JF',
          home_page_url: 'https://jf.example/',
          feed_url: 'https://jf.example/feed.json',
          authors: [{ name: 'Feed Author' }],
          items: [
            {
              id: 1,
              url: '/p/1',
              title: 'One',
              content_text: 'Line <1>\n\nLine 2',
              date_published: '2026-05-01T00:00:00Z',
              attachments: [
                {
                  url: '/a.mp3',
                  mime_type: 'audio/mpeg',
                  size_in_bytes: 5,
                  duration_in_seconds: 60,
                },
              ],
            },
            { id: '2', content_html: '<p>Two</p>', authors: [{ name: 'Item Author' }] },
            'not an object',
          ],
        }),
      ),
    );
    expect(feed).toMatchObject({ format: 'json', title: 'JF', siteUrl: 'https://jf.example/' });
    expect(feed.entries).toHaveLength(2);
    expect(feed.entries[0]).toMatchObject({
      identityKey: 'g:1',
      url: 'https://jf.example/p/1',
      author: 'Feed Author',
      contentHtml: '<p>Line &lt;1&gt;</p><p>Line 2</p>',
      enclosures: [
        {
          url: 'https://jf.example/a.mp3',
          mimeType: 'audio/mpeg',
          lengthBytes: 5,
          durationSeconds: 60,
        },
      ],
    });
    expect(feed.entries[1]).toMatchObject({ author: 'Item Author', contentHtml: '<p>Two</p>' });
  });

  it('rejects JSON that is not a JSON Feed', () => {
    expect(parse('{"hello": "world"}')).toMatchObject({
      ok: false,
      error: { reason: 'not_a_feed' },
    });
    expect(parse('{"broken": ')).toMatchObject({ ok: false, error: { reason: 'invalid_json' } });
  });
});

describe('encodings', () => {
  it('honours BOM, then HTTP charset, then the XML declaration', () => {
    // "Café" in windows-1252 is 43 61 66 E9.
    const latin = Buffer.concat([
      Buffer.from('<?xml version="1.0" encoding="windows-1252"?><rss><channel><title>Caf'),
      Buffer.from([0xe9]),
      Buffer.from('</title></channel></rss>'),
    ]);
    expect(ok(parse(latin)).title).toBe('Café');
    expect(decodeFeedBytes(latin, 'text/xml; charset=iso-8859-1').source).toBe('http');
    expect(decodeFeedBytes(latin).source).toBe('xml-declaration');

    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('<rss><channel><title>Ünï</title></channel></rss>', 'utf16le'),
    ]);
    expect(ok(parse(utf16)).title).toBe('Ünï');
    expect(decodeFeedBytes(Buffer.from('<rss/>')).source).toBe('default');
  });

  it('decodes Shift_JIS from the HTTP header', () => {
    const sjis = Buffer.concat([
      Buffer.from('<rss><channel><title>'),
      Buffer.from([0x93, 0xfa, 0x96, 0x7b]), // 日本
      Buffer.from('</title></channel></rss>'),
    ]);
    expect(ok(parse(sjis, 'application/rss+xml; charset=Shift_JIS')).title).toBe('日本');
  });
});

describe('hostile and broken input', () => {
  it('never expands DTD entities (billion laughs)', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">${Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${String(i + 1)} "${`&lol${i === 0 ? '' : String(i)};`.repeat(10)}">`).join('')}]>
      <rss><channel><title>&lol9;</title><item><guid>1</guid><title>&lol9;</title></item></channel></rss>`;
    const feed = ok(parse(bomb));
    expect(feed.title).toBe('&lol9;');
    expect(JSON.stringify(feed).length).toBeLessThan(2000);
  });

  it('never resolves external entities (XXE)', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><title>&xxe;</title></channel></rss>`;
    const feed = ok(parse(xxe));
    expect(feed.title).toBe('&xxe;');
    expect(JSON.stringify(feed)).not.toContain('root:');
  });

  const nested = (n: number, open = '<div>', close = '</div>') =>
    `<rss><channel><title>Deep</title><item><guid>1</guid><description>${open.repeat(n)}x${close.repeat(n)}</description></item></channel></rss>`;

  it('refuses absurd nesting before the XML library sees it', () => {
    // 50,000 levels took the library ~9 s on CI (its cost is tags × depth).
    const result = parse(nested(50_000));
    expect(result).toMatchObject({ ok: false, error: { code: 'parse', reason: 'too_deep' } });
  });

  it('still parses deep but plausible nesting', () => {
    expect(ok(parse(nested(900))).entries).toHaveLength(1);
  });

  it('does not count comments, CDATA, or self-closing tags as nesting', () => {
    expect(ok(parse(nested(5000, '<!-- <div> -->', ''))).entries).toHaveLength(1);
    expect(ok(parse(nested(5000, '<br/>', ''))).entries).toHaveLength(1);
    const cdata = `<![CDATA[${'<div>'.repeat(5000)}]]>`;
    expect(ok(parse(nested(1, cdata, ''))).entries).toHaveLength(1);
  });

  it('recovers from bare ampersands, stray "<", and missing closing tags', () => {
    const feed = ok(
      parse(
        '<rss><channel><title>AT&T News</title><item><guid>1</guid><title>Still here & 2 < 3</title></item>',
      ),
    );
    expect(feed.title).toBe('AT&T News');
    expect(feed.entries[0]?.title).toBe('Still here & 2 < 3');
  });

  it('rejects web pages, empty bodies, and unknown documents with a reason', () => {
    expect(parse('<!doctype html><html><head><title>Hi</title></head></html>')).toMatchObject({
      ok: false,
      error: { reason: 'not_a_feed' },
    });
    expect(parse('   ')).toMatchObject({ ok: false, error: { reason: 'empty' } });
    expect(parse('<svg></svg>')).toMatchObject({
      ok: false,
      error: { code: 'parse', reason: 'not_a_feed' },
    });
  });

  it('drops dangerous URL schemes', () => {
    const feed = ok(
      parse(rss('<item><guid>1</guid><title>x</title><link>javascript:alert(1)</link></item>')),
    );
    expect(feed.entries[0]?.url).toBeNull();
  });
});

describe('canonicalUrl', () => {
  it('strips tracking parameters and fragments but keeps meaningful ones', () => {
    expect(canonicalUrl('https://EX.com:443/a?utm_source=x&id=5&fbclid=1#frag')).toBe(
      'https://ex.com/a?id=5',
    );
    expect(canonicalUrl('https://ex.com/a?utm_medium=y')).toBe('https://ex.com/a');
    expect(canonicalUrl('mailto:x@y.z')).toBeNull();
  });
});

describe('wide encodings (XML 1.0 Appendix F)', () => {
  const doc = '<?xml version="1.0"?><rss><channel><title>Wïde ✓</title></channel></rss>';
  const utf32 = (s: string, le: boolean) => {
    const cps = Array.from(s).map((c) => c.codePointAt(0) ?? 0);
    const out = Buffer.alloc(cps.length * 4);
    cps.forEach((cp, i) => (le ? out.writeUInt32LE(cp, i * 4) : out.writeUInt32BE(cp, i * 4)));
    return out;
  };
  const be16 = (s: string) => Buffer.from(s, 'utf16le').swap16();

  it.each([
    ['UTF-16LE without a BOM', Buffer.from(doc, 'utf16le')],
    ['UTF-16BE without a BOM', be16(doc)],
    ['UTF-16BE with a BOM', Buffer.concat([Buffer.from([0xfe, 0xff]), be16(doc)])],
    ['UTF-32LE without a BOM', utf32(doc, true)],
    ['UTF-32BE without a BOM', utf32(doc, false)],
    ['UTF-32LE with a BOM', Buffer.concat([Buffer.from([0xff, 0xfe, 0, 0]), utf32(doc, true)])],
    ['UTF-32BE with a BOM', Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), utf32(doc, false)])],
  ])('reads %s', (_name, bytes) => {
    expect(ok(parse(bytes)).title).toBe('Wïde ✓');
  });
});

describe('relative links inside article HTML', () => {
  it('resolves against the article URL in RSS', () => {
    const feed = ok(
      parse(
        rss(`<item><guid>1</guid><link>https://blog.example.com/posts/x/</link>
          <description>&lt;a href="/about/"&gt;a&lt;/a&gt; &lt;img src="pic.png" srcset="pic.png 1x, /pic@2x.png 2x"&gt; &lt;a href="#n"&gt;n&lt;/a&gt; &lt;a href="https://other.example/"&gt;o&lt;/a&gt; &lt;a href="mailto:x@y.z"&gt;m&lt;/a&gt;</description></item>`),
      ),
    );
    expect(feed.entries[0]?.summaryHtml).toBe(
      '<a href="https://blog.example.com/about/">a</a> <img src="https://blog.example.com/posts/x/pic.png" srcset="https://blog.example.com/posts/x/pic.png 1x, https://blog.example.com/pic@2x.png 2x"> <a href="#n">n</a> <a href="https://other.example/">o</a> <a href="mailto:x@y.z">m</a>',
    );
  });

  it('prefers an explicit xml:base on the Atom content element', () => {
    const feed = ok(
      parse(`<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title><entry><id>1</id><title>e</title>
        <link href="https://site.example/post"/>
        <content type="html" xml:base="https://cdn.example/assets/">&lt;img src="a.png"&gt;</content></entry></feed>`),
    );
    expect(feed.entries[0]?.contentHtml).toBe('<img src="https://cdn.example/assets/a.png">');
  });

  it('leaves text untouched, entities included', () => {
    const feed = ok(
      parse(
        rss(
          '<item><guid>1</guid><link>https://b.example/p</link><description>&lt;p&gt;5 &amp;lt; 6 &amp;amp; &lt;a href="q?a=1&amp;amp;b=2"&gt;x&lt;/a&gt;&lt;/p&gt;</description></item>',
        ),
      ),
    );
    expect(feed.entries[0]?.summaryHtml).toBe(
      '<p>5 &lt; 6 &amp; <a href="https://b.example/q?a=1&amp;b=2">x</a></p>',
    );
  });
});
