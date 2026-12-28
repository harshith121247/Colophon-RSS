import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createImageSigner,
  decloakOffline,
  embedSource,
  isPixelSized,
  isProxiedImage,
  needsNetworkDecloak,
  readingMinutes,
  sanitizeHtml,
  stripTrackingParams,
  verifyImageRequest,
} from './index';
import { problems } from './testing/safety';

const keys = [{ id: 'k1', secret: 's'.repeat(40) }];
const signImage = createImageSigner(keys);

describe('sanitizeHtml: keeps the writing', () => {
  it('keeps text, structure, tables, code, and quotes', async () => {
    const html =
      '<h2>Title</h2><p>Some <strong>bold</strong> and <em>italic</em>.</p><ul><li>one</li></ul>' +
      '<blockquote cite="https://q.example">quote</blockquote><pre><code>let x = 1;</code></pre>' +
      '<table><thead><tr><th scope="col">A</th></tr></thead><tbody><tr><td colspan="2">1</td></tr></tbody></table>' +
      '<details open><summary>More</summary>Hidden</details><figure><figcaption>Cap</figcaption></figure>';
    const out = await sanitizeHtml(html);
    expect(out.html).toBe(html.replace('<details open>', '<details open="">'));
    expect(out.report).toMatchObject({ elementsRemoved: 0, trackersRemoved: 0 });
  });

  it('drops classes, ids, and styles but keeps the content they decorated', async () => {
    const out = await sanitizeHtml('<p class="x" id="y" style="color:red">Hi</p><font>old</font>');
    expect(out.html).toBe('<p>Hi</p>old');
  });

  it('counts words and reading time, across blocks and in CJK', async () => {
    const out = await sanitizeHtml('<p>One two</p><p>three</p>');
    expect(out).toMatchObject({ text: 'One two three', wordCount: 3 });
    expect((await sanitizeHtml('<p>日本語の文章</p>')).wordCount).toBe(6);
    expect(readingMinutes(0)).toBe(0);
    expect(readingMinutes(50)).toBe(1);
    expect(readingMinutes(2300)).toBe(10);
  });

  it('returns empty output for empty or whitespace input', async () => {
    expect((await sanitizeHtml(null)).html).toBe('');
    expect((await sanitizeHtml('  \n ')).html).toBe('');
    expect((await sanitizeHtml('<script>alert(1)</script>')).html).toBe('');
  });
});

describe('sanitizeHtml: trackers', () => {
  it('removes pixels and known tracker images, and links left empty by them', async () => {
    const out = await sanitizeHtml(
      '<p>Text<img src="https://feeds.feedburner.com/~r/blog/~4/abc" height="1" width="1">' +
        '<img src="https://cdn.example/1x1.gif" width="1" height="1">' +
        '<a href="https://feeds.feedburner.com/~ff/blog?a=1"><img src="https://feeds.feedburner.com/~ff/blog?d=x"></a>' +
        '<a href="https://ok.example/"><img src="https://pixel.wp.com/g.gif"></a></p>',
    );
    expect(out.html).toBe('<p>Text</p>');
    // The FeedBurner share button counts twice: its tracker link and the tracker image in it.
    expect(out.report.trackersRemoved).toBe(5);
  });

  it('keeps ordinary images, made lazy', async () => {
    const out = await sanitizeHtml(
      '<img src="https://cdn.example/photo.jpg" alt="A photo" width="800">',
    );
    expect(out.html).toBe(
      '<img src="https://cdn.example/photo.jpg" alt="A photo" width="800" loading="lazy" decoding="async">',
    );
  });

  it('pixel size detection', () => {
    expect(isPixelSized('1', '1')).toBe(true);
    expect(isPixelSized('0', null)).toBe(true);
    expect(isPixelSized(null, '1')).toBe(true);
    expect(isPixelSized('1', '200')).toBe(false);
    expect(isPixelSized(null, null)).toBe(false);
  });
});

describe('sanitizeHtml: links', () => {
  it('strips tracking parameters and adds rel', async () => {
    const out = await sanitizeHtml(
      '<a href="https://x.example/a?utm_source=rss&id=7&fbclid=abc#top">a</a>',
    );
    expect(out.html).toBe('<a href="https://x.example/a?id=7#top" rel="noopener noreferrer">a</a>');
    expect(out.report.paramsStripped).toBe(2);
  });

  it('unwraps redirectors offline and shorteners through the resolver, bounded', async () => {
    const asked: string[] = [];
    const out = await sanitizeHtml(
      '<a href="https://l.facebook.com/l.php?u=https%3A%2F%2Freal.example%2F">fb</a>' +
        '<a href="https://t.co/one">one</a><a href="https://t.co/one">again</a><a href="https://bit.ly/two">two</a>' +
        '<a href="https://t.co/broken">broken</a>',
      {
        maxRedirectLookups: 2,
        resolveRedirect: (url) => {
          asked.push(url);
          return Promise.resolve(
            url.endsWith('one') ? 'https://dest.example/one?utm_medium=x' : null,
          );
        },
      },
    );
    expect(asked).toEqual(['https://t.co/one', 'https://bit.ly/two']);
    expect(out.html).toContain('href="https://real.example/"');
    expect(out.html).toContain('href="https://dest.example/one"');
    expect(out.html).toContain('href="https://bit.ly/two"');
    expect(out.html).toContain('href="https://t.co/broken"');
    expect(out.report.linksDecloaked).toBe(3);
  });

  it('a failing resolver leaves the link as it was', async () => {
    const out = await sanitizeHtml('<a href="https://t.co/x">x</a>', {
      resolveRedirect: () => Promise.reject(new Error('down')),
    });
    expect(out.html).toContain('href="https://t.co/x"');
  });

  it('extracts the link graph: canonical URL, registrable domain, anchor text, deduplicated', async () => {
    const out = await sanitizeHtml(
      '<a href="https://blog.example.co.uk/post?utm_source=x#c">A  great\n post</a>' +
        '<a href="https://blog.example.co.uk/post">dup</a><a href="mailto:me@example.com">mail</a>' +
        '<a href="https://other.example/"><img src="https://cdn.example/i.png"></a>',
    );
    expect(out.links).toEqual([
      {
        normalizedUrl: 'https://blog.example.co.uk/post',
        targetDomain: 'example.co.uk',
        anchorText: 'A great post',
      },
      { normalizedUrl: 'https://other.example/', targetDomain: 'other.example', anchorText: null },
    ]);
  });

  it('unwraps links with unusable targets but keeps their text', async () => {
    const out = await sanitizeHtml('<a href="javascript:x()">keep me</a><a>bare</a>');
    expect(out.html).toBe('keep mebare');
  });

  it('redirector and tracking helpers', () => {
    expect(decloakOffline('https://www.google.com/url?q=https://a.example/&sa=D')).toBe(
      'https://a.example/',
    );
    expect(decloakOffline('https://out.reddit.com/t3?url=javascript:alert(1)')).toBeNull();
    expect(decloakOffline('https://a.example/')).toBeNull();
    expect(needsNetworkDecloak('https://t.co/abc')).toBe(true);
    expect(needsNetworkDecloak('https://feeds.feedburner.com/~r/blog/~3/x/')).toBe(true);
    expect(needsNetworkDecloak('https://notbit.ly/abc')).toBe(false);
    expect(stripTrackingParams('https://a.example/?utm_x=1')).toEqual({
      url: 'https://a.example/',
      removed: 1,
    });
    expect(stripTrackingParams('not a url')).toEqual({ url: 'not a url', removed: 0 });
  });
});

describe('sanitizeHtml: embeds and media', () => {
  it('allows YouTube and Vimeo only, in privacy mode', () => {
    expect(embedSource('https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&start=42')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42',
    );
    expect(embedSource('//player.vimeo.com/video/123456')).toBe(
      'https://player.vimeo.com/video/123456?dnt=1',
    );
    expect(embedSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(embedSource('https://evil.example/embed/abcdefgh')).toBeNull();
  });

  it('turns other iframes, audio, and video into links', async () => {
    const out = await sanitizeHtml(
      '<p><iframe src="https://maps.example/embed"></iframe></p>' +
        '<audio controls><source src="https://cdn.example/ep%201.mp3"></audio><video src="relative.mp4"></video>',
    );
    expect(out.html).toBe(
      '<p><a href="https://maps.example/embed" rel="noopener noreferrer">Embedded content from maps.example</a></p>' +
        '<a href="https://cdn.example/ep%201.mp3" rel="noopener noreferrer">Audio: ep 1.mp3</a>',
    );
    expect(out.report.embedsBlocked).toBe(1);
  });
});

describe('sanitizeHtml: images through the proxy', () => {
  it('signs src, srcset, and picture sources; lazy and noscript images resolved', async () => {
    const out = await sanitizeHtml(
      '<img data-src="https://cdn.example/real.jpg" src="https://cdn.example/placeholder.gif">' +
        '<img src="https://cdn.example/a.jpg" srcset="https://cdn.example/a.jpg 1x, https://cdn.example/a2.jpg 2x" sizes="50vw">' +
        '<picture><source srcset="https://cdn.example/b.avif" type="image/avif" onerror="x"><img src="https://cdn.example/b.jpg"></picture>' +
        '<img src="data:image/png;base64,AAAA"><noscript><img src="https://cdn.example/fallback.jpg"></noscript>',
      { signImage },
    );
    expect(problems(out.html)).toEqual([]);
    const { JSDOM } = await import('jsdom');
    const doc = new JSDOM(out.html).window.document;
    const originals = Array.from(doc.querySelectorAll('img')).map((img) => {
      const [, keyId = '', sig = '', encoded = ''] = (img.getAttribute('src') ?? '')
        .split('/')
        .slice(2);
      return verifyImageRequest(keys, keyId, sig, encoded);
    });
    expect(originals).toEqual([
      'https://cdn.example/real.jpg',
      'https://cdn.example/a.jpg',
      'https://cdn.example/b.jpg',
      'https://cdn.example/fallback.jpg',
    ]);
    expect(doc.querySelector('img[srcset]')?.getAttribute('sizes')).toBe('50vw');
    expect(doc.querySelector('source')?.getAttribute('type')).toBe('image/avif');
  });

  it('signatures: verified, rejected when tampered, retired, or not http(s)', () => {
    const src = signImage('https://cdn.example/x.png') ?? '';
    expect(isProxiedImage(src)).toBe(true);
    const [, , keyId = '', sig = '', encoded = ''] = src.split('/').slice(1);
    expect(verifyImageRequest(keys, keyId, sig, encoded)).toBe('https://cdn.example/x.png');
    const other = Buffer.from('https://evil.example/').toString('base64url');
    expect(verifyImageRequest(keys, keyId, sig, other)).toBeNull();
    expect(verifyImageRequest(keys, 'k0', sig, encoded)).toBeNull();
    expect(
      verifyImageRequest([{ id: 'k2', secret: 't'.repeat(40) }, ...keys], keyId, sig, encoded),
    ).toBe('https://cdn.example/x.png');
    expect(signImage('javascript:alert(1)')).toBeNull();
    expect(() => createImageSigner([{ id: 'k1', secret: 'short' }])).toThrow();
    expect(() => createImageSigner([])).toThrow();
  });
});

describe('sanitizeHtml: properties', () => {
  const tags = [
    'p',
    'a',
    'img',
    'script',
    'svg',
    'iframe',
    'style',
    'div',
    'noscript',
    'math',
    'form',
    'template',
    'table',
    'td',
    'video',
  ];
  const attrs = [
    'href="javascript:alert(1)"',
    'src="https://x.example/i.png"',
    'onerror="alert(1)"',
    'style="x:y"',
    'href="https://t.co/a?utm_source=1"',
    'srcset="data:x 1x"',
    'width="1" height="1"',
    'id="x"',
    'src="https://www.youtube.com/embed/abcdefgh"',
    'xlink:href="javascript:1"',
  ];
  const node: fc.Memo<string> = fc.memo((depth) =>
    depth <= 0
      ? fc.oneof(
          fc.string({ maxLength: 8 }),
          fc.constantFrom('&lt;', '<', '>', '"', '</noscript>', '<!--', ']]>'),
        )
      : fc
          .tuple(
            fc.constantFrom(...tags),
            fc.subarray(attrs, { maxLength: 3 }),
            fc.array(node(depth - 1), { maxLength: 3 }),
          )
          .map(([tag, a, children]) => `<${tag} ${a.join(' ')}>${children.join('')}</${tag}>`),
  );

  it('output is always safe and a fixed point', async () => {
    await fc.assert(
      fc.property(node(4), async (html) => {
        const out = await sanitizeHtml(html, { signImage });
        expect(problems(out.html)).toEqual([]);
        expect((await sanitizeHtml(out.html, { signImage })).html).toBe(out.html);
      }),
      { numRuns: 400 },
    );
  }, 120_000);
});

describe('link rules, one by one', () => {
  it.each([
    ['https://www.google.com/url?url=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://lm.facebook.com/l.php?u=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://l.instagram.com/?u=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://out.reddit.com/t3_x?url=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://www.youtube.com/redirect?q=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://slack-redir.net/link?url=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://t.umblr.com/redirect?z=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    ['https://exit.sc/?url=https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    [
      'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fa.example%2F',
      'https://a.example/',
    ],
    ['https://href.li/?https%3A%2F%2Fa.example%2F', 'https://a.example/'],
    [
      'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fa.example%2F',
      'https://a.example/',
    ],
    ['https://disq.us/url?url=https%3A%2F%2Fa.example%2F%3Ax1y2', 'https://a.example/'],
    // Nested redirectors unwrap up to three hops.
    [
      'https://www.google.com/url?q=https%3A%2F%2Fl.facebook.com%2Fl.php%3Fu%3Dhttps%253A%252F%252Fa.example%252F',
      'https://a.example/',
    ],
    // Unknown paths on known hosts are left alone.
    ['https://www.google.com/search?q=https%3A%2F%2Fa.example%2F', null],
    ['https://out.reddit.com/t3_x', null],
  ])('unwraps %s', (input, expected) => {
    expect(decloakOffline(input)).toBe(expected);
  });

  it.each([
    'https://bit.ly/x',
    'https://j.mp/x',
    'https://lnkd.in/x',
    'https://buff.ly/x',
    'https://ow.ly/x',
    'https://dlvr.it/x',
    'https://ift.tt/x',
    'https://trib.al/x',
    'https://tinyurl.com/x',
    'https://is.gd/x',
    'https://rebrand.ly/x',
    'https://fb.me/x',
    'https://wp.me/x',
    'https://feedproxy.google.com/~r/a/~3/b/',
    'https://example.substack.com/redirect/abc',
    'https://click.convertkit-mail.com/x',
  ])('resolves %s over the network', (input) => {
    expect(needsNetworkDecloak(input)).toBe(true);
  });

  it('never unwraps to a non-web address', () => {
    expect(needsNetworkDecloak('javascript:alert(1)')).toBe(false);
    expect(decloakOffline('https://l.facebook.com/l.php?u=data%3Atext%2Fhtml%2Cx')).toBeNull();
  });
});
