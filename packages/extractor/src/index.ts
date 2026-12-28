/**
 * @colophon/extractor — full-article extraction with Mozilla Readability, for feeds that only
 * send teasers. The result goes through the same sanitizer as feed content (ADR 0010).
 */
import { Readability } from '@mozilla/readability';
import { sanitizeHtml, type SanitizeOptions, type SanitizedHtml } from '@colophon/content';
import { JSDOM, VirtualConsole } from 'jsdom';

/** Bumped when extraction changes enough to redo stored articles (from their snapshots). */
export const EXTRACTOR_VERSION = 2;

/** Pages larger than this are not parsed (the fetcher caps bodies at the same size). */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;

/** Fewer characters of article text than this is not a real article. */
const MIN_ARTICLE_CHARS = 500;

export type ExtractionOutcome = {
  /** The page's own cover photo, as it names it for sharing (`og:image`). */
  image?: string | null;
} & (
  | ({
      status: 'ok';
      title: string | null;
      byline: string | null;
      lang: string | null;
    } & SanitizedHtml)
  | { status: 'empty' | 'paywalled' | 'failed'; reason: string }
);

export interface ExtractionInput {
  /** The fetched page. */
  html: string;
  /** The page's final URL, for resolving relative links and images. */
  url: string;
  /** Plain text the feed already provides; extraction that adds nothing is "empty". */
  feedText?: string | null;
}

/**
 * Signals that a page hides its article behind a subscription: structured data saying the
 * content isn't free, or the markup of the common paywall vendors.
 */
const PAYWALL_MARKERS = [
  /"isAccessibleForFree"\s*:\s*(?:false|"false")/i,
  /class="[^"]*\b(?:paywall|piano-paywall|tp-container-inner|meteredContent|subscriber-only|premium-content|regwall)\b/i,
  /\bdata-paywall\b/i,
];

/** Named for sharing, but the same on every page: the website's logo, not a photo. */
const NOT_A_PHOTO = /(?:\b|_)(?:logo|favicon|default|placeholder|avatar)(?:\b|_)|\.svg$/i;
const MAX_IMAGE_URL = 2048;

function coverPhoto(document: Document, pageUrl: string): string | null {
  for (const name of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image']) {
    const raw = document
      .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
      ?.getAttribute('content')
      ?.trim();
    if (!raw || !URL.canParse(raw, pageUrl)) continue;
    const url = new URL(raw, pageUrl);
    if (!/^https?:$/.test(url.protocol) || url.href.length > MAX_IMAGE_URL) continue;
    if (!NOT_A_PHOTO.test(url.pathname)) return url.href;
  }
  return null;
}

/** Pulls the article out of a fetched page and sanitizes it. Never throws. */
export async function extractArticle(
  input: ExtractionInput,
  options: SanitizeOptions = {},
): Promise<ExtractionOutcome> {
  if (Buffer.byteLength(input.html) > MAX_PAGE_BYTES) {
    return { status: 'failed', reason: 'page too large' };
  }
  let dom: JSDOM | undefined;
  try {
    // No scripts, no subresources, and page console output kept out of our logs.
    dom = new JSDOM(input.html, { url: input.url, virtualConsole: new VirtualConsole() });
    const lang = dom.window.document.documentElement.getAttribute('lang');
    // Read first: Readability takes the page apart.
    const image = coverPhoto(dom.window.document, input.url);
    const article = new Readability(dom.window.document, { keepClasses: false }).parse();
    const paywalled = PAYWALL_MARKERS.some((re) => re.test(input.html));
    const text = article?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    if (!article?.content || text.length < MIN_ARTICLE_CHARS) {
      return paywalled
        ? { status: 'paywalled', image, reason: 'subscription required' }
        : { status: 'empty', image, reason: 'no article text found' };
    }
    const feedText = input.feedText?.replace(/\s+/g, ' ').trim() ?? '';
    if (feedText && text.length <= feedText.length) {
      return paywalled
        ? { status: 'paywalled', image, reason: 'page shows no more than the feed' }
        : { status: 'empty', image, reason: 'page has no more text than the feed' };
    }

    const sanitized = await sanitizeHtml(article.content, options);
    if (!sanitized.text) return { status: 'empty', image, reason: 'nothing left after sanitizing' };
    return {
      status: 'ok',
      image,
      title: blankToNull(article.title),
      byline: blankToNull(article.byline),
      lang: blankToNull(article.lang) ?? blankToNull(lang),
      ...sanitized,
    };
  } catch (err) {
    return {
      status: 'failed',
      reason: err instanceof Error ? err.message.slice(0, 200) : 'unreadable page',
    };
  } finally {
    dom?.window.close();
  }
}

/** Trimmed text, or null when missing or blank. */
function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') return null;
  return trimmed;
}

export type FullTextMode = 'auto' | 'always' | 'never';

export interface FeedContentSummary {
  /** The entry's link; nothing to fetch without one. */
  url: string | null;
  /** Words in the best content the feed sent (content, else summary), after sanitizing. */
  wordCount: number;
  /** That content's plain text, to spot "Read more" teasers. */
  text: string;
}

/** Below this many words, an entry in an `auto` feed is treated as a teaser. */
const TEASER_WORDS = 150;
const TEASER_ENDINGS =
  /(?:…|\.\.\.|\[…\]|\[\.\.\.\]|read more|continue reading|keep reading|read the full (?:story|article|post))\W*$/i;

/** Decides whether an entry should get a full-text fetch under its feed's mode. */
export function shouldExtract(mode: FullTextMode, entry: FeedContentSummary): boolean {
  if (!entry.url || mode === 'never') return false;
  if (mode === 'always') return true;
  return entry.wordCount < TEASER_WORDS || TEASER_ENDINGS.test(entry.text);
}
