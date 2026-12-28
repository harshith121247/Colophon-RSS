import { readFileSync } from 'node:fs';
import { createImageSigner } from '@colophon/content';
import { describe, expect, it } from 'vitest';
import { EXTRACTOR_VERSION, MAX_PAGE_BYTES, extractArticle, shouldExtract } from './index';

const page = (name: string) =>
  readFileSync(new URL(`../../../fixtures/articles/${name}`, import.meta.url), 'utf8');
const url = 'https://site.example/2026/11/post/';
const signImage = createImageSigner([{ id: 'k1', secret: 's'.repeat(40) }]);

describe('extractArticle', () => {
  it.each(['wordpress.html', 'substack.html', 'ghost.html'])(
    'keeps only the article from %s',
    async (name) => {
      const out = await extractArticle({ html: page(name), url });
      expect(out.status).toBe('ok');
      if (out.status !== 'ok') return;
      expect(out.wordCount).toBeGreaterThan(400);
      // Navigation, sidebars, comments, cookie banners, and forms are gone.
      for (const noise of [
        'Section 3',
        'Popular post',
        'great post, thanks',
        'We use cookies',
        'Subscribe to get',
        'Copyright',
      ]) {
        expect(out.text).not.toContain(noise);
      }
      expect(out.lang).toBe('en');
    },
  );

  it('resolves relative links and images against the page, then signs images', async () => {
    const out = await extractArticle({ html: page('wordpress.html'), url }, { signImage });
    if (out.status !== 'ok') throw new Error(out.status);
    expect(out.html).toMatch(/<img src="\/api\/img\/k1\//);
    expect(out.html).not.toContain('pixel.wp.com');
    expect(out.links.map((l) => l.normalizedUrl)).toContain('https://other.example/story');
    expect(out.report.trackersRemoved).toBe(1);
    expect(out.title).toContain('Mending the ferry dock');
  });

  it('keeps privacy-mode video embeds', async () => {
    const out = await extractArticle({ html: page('ghost.html'), url });
    if (out.status !== 'ok') throw new Error(out.status);
    expect(out.html).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });

  it('neutralizes a hostile page', async () => {
    const out = await extractArticle({ html: page('hostile.html'), url });
    if (out.status !== 'ok') throw new Error(out.status);
    expect(out.html).not.toMatch(/onclick|onerror|javascript:|<script|<svg|<form|password/i);
  });

  it('recognizes paywalls and empty pages', async () => {
    expect(await extractArticle({ html: page('paywalled.html'), url })).toMatchObject({
      status: 'paywalled',
    });
    expect(await extractArticle({ html: page('empty.html'), url })).toMatchObject({
      status: 'empty',
    });
  });

  it('reads the page’s cover photo, also when the article itself is locked', async () => {
    expect((await extractArticle({ html: page('wordpress.html'), url })).image).toBe(
      'https://site.example/uploads/ferry-dock.jpg',
    );
    expect((await extractArticle({ html: page('paywalled.html'), url })).image).toBe(
      'https://cdn.example/cover.jpg',
    );
  });

  it.each([
    ['https://x.example/assets/logo.png', null],
    ['/img/default-share.jpg', null],
    ['/brand.svg', null],
    ['javascript:alert(1)', null],
    ['data:image/png;base64,AAAA', null],
    ['http://[broken', null],
    ['//cdn.example/analogous.jpg', 'https://cdn.example/analogous.jpg'],
  ])('takes %s for a cover photo only if it can be one', async (content, expected) => {
    const html = `<head><meta property="og:image" content="${content}"></head><p>x</p>`;
    expect((await extractArticle({ html, url })).image).toBe(expected);
  });

  it('is empty when the page has no more than the feed already sent', async () => {
    const full = await extractArticle({ html: page('substack.html'), url });
    if (full.status !== 'ok') throw new Error(full.status);
    expect(
      await extractArticle({ html: page('substack.html'), url, feedText: full.text }),
    ).toMatchObject({ status: 'empty' });
  });

  it('refuses oversized pages and survives garbage', async () => {
    expect(await extractArticle({ html: 'x'.repeat(MAX_PAGE_BYTES + 1), url })).toMatchObject({
      status: 'failed',
    });
    expect((await extractArticle({ html: '\u0000<<<>>>', url })).status).toBe('empty');
    expect((await extractArticle({ html: '<p>x</p>', url: 'not a url' })).status).toBe('failed');
    expect(EXTRACTOR_VERSION).toBeGreaterThan(0);
  });
});

describe('shouldExtract', () => {
  const entry = (wordCount: number, text = 'Some text.') => ({ url, wordCount, text });

  it('follows the feed mode', () => {
    expect(shouldExtract('never', entry(10))).toBe(false);
    expect(shouldExtract('always', entry(5000))).toBe(true);
    expect(shouldExtract('always', { url: null, wordCount: 0, text: '' })).toBe(false);
  });

  it('auto: only teasers', () => {
    expect(shouldExtract('auto', entry(40))).toBe(true);
    expect(shouldExtract('auto', entry(900))).toBe(false);
    expect(
      shouldExtract('auto', entry(300, 'The first part of the story… Continue reading →')),
    ).toBe(true);
    expect(shouldExtract('auto', entry(300, 'It ended there [...]'))).toBe(true);
    expect(shouldExtract('auto', entry(300, 'A complete post that ends normally.'))).toBe(false);
  });
});
