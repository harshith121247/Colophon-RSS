import createDOMPurify, { type Config, type DOMPurify } from 'dompurify';
import { JSDOM } from 'jsdom';
import { decloakOffline, needsNetworkDecloak } from './decloak';
import { isProxiedImage, rewriteSrcset } from './images';
import { isPixelSized, isTrackerImageUrl, isTrackerLinkUrl } from './trackers';
import { canonicalUrl, httpUrl, registrableDomain, stripTrackingParams } from './urls';

/**
 * Bumped whenever the rules below change in a way that should reach stored articles. The
 * reprocess sweep re-sanitizes every entry with an older version (ADR 0010).
 *
 * 2: the same rules, plus the search vector saved with the cleaned text (Phase 7), so
 *    the sweep fills search in for entries stored before it existed.
 */
export const SANITIZER_VERSION = 2;

/** The door list: everything else is removed (its text is kept, its markup is not). */
const ALLOWED_TAGS = [
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'iframe',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'picture',
  'pre',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'small',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'var',
  'wbr',
];

// No `id`, `name`, or `class`: they would let content clobber page globals or borrow app styles.
const ALLOWED_ATTR = [
  'abbr',
  'allowfullscreen',
  'alt',
  'cite',
  'colspan',
  'datetime',
  'dir',
  'headers',
  'height',
  'href',
  'lang',
  'open',
  'referrerpolicy',
  'reversed',
  'rowspan',
  'sandbox',
  'scope',
  'sizes',
  'span',
  'src',
  'srcset',
  'start',
  'title',
  'type',
  'width',
];

const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original'];

/** Attributes that only mean something on certain elements; removed everywhere else. */
const ONLY_ON: Record<string, string[]> = {
  href: ['A'],
  src: ['IMG', 'IFRAME'],
  srcset: ['IMG', 'SOURCE'],
  sizes: ['IMG', 'SOURCE'],
  cite: ['BLOCKQUOTE', 'Q', 'DEL', 'INS'],
  allowfullscreen: ['IFRAME'],
  referrerpolicy: ['IFRAME'],
  sandbox: ['IFRAME'],
};
const EMBED_SANDBOX = 'allow-scripts allow-same-origin allow-presentation allow-popups';
const EMBED_REFERRER = 'strict-origin-when-cross-origin';

/** The only iframe sources that survive: privacy-mode YouTube and Vimeo players. */
const EMBED_SRC = [
  /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{6,20}(?:\?start=\d{1,6})?$/,
  /^https:\/\/player\.vimeo\.com\/video\/\d{1,12}\?dnt=1$/,
];

const PURIFY_CONFIG = {
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  // DOMPurify checks every attribute value against this, so values without a scheme (widths,
  // relative paths) must pass; DOMPurify's own pattern, with only http(s) and mailto allowed
  // as schemes. Relative URLs are then dropped by the post-pass, except signed proxy paths.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_DOM_FRAGMENT: true as const,
} satisfies Config;

interface Engine {
  window: JSDOM['window'];
  purify: DOMPurify;
}

let shared: Engine | undefined;

/** One DOM and DOMPurify instance per process; jsdom runs no scripts and loads nothing. */
function engine(): Engine {
  if (shared) return shared;
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const purify = createDOMPurify(window);
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName === 'IFRAME') {
      // Defense in depth: the pre-pass rebuilds embeds, but markup hidden from it (inside a
      // <template>, say) still reaches here. A wrong source loses its src and is dropped.
      const src = node.getAttribute('src');
      if (!src || !EMBED_SRC.some((re) => re.test(src))) node.removeAttribute('src');
      node.setAttribute('sandbox', EMBED_SANDBOX);
      node.setAttribute('referrerpolicy', EMBED_REFERRER);
    }
    for (const [name, tags] of Object.entries(ONLY_ON)) {
      if (!tags.includes(node.nodeName)) node.removeAttribute(name);
    }
  });
  shared = { window, purify };
  return shared;
}

/** What the sanitizer removed or changed, shown to readers as "what we removed". */
export interface RemovalReport {
  /** Elements not on the allowlist (scripts, forms, styles, unknown tags). */
  elementsRemoved: number;
  trackersRemoved: number;
  linksDecloaked: number;
  paramsStripped: number;
  /** Iframes from sites other than YouTube and Vimeo, turned into plain links. */
  embedsBlocked: number;
}

/** One outbound link, for the link graph (`entry_links`). */
export interface ExtractedLink {
  normalizedUrl: string;
  targetDomain: string;
  anchorText: string | null;
}

export interface SanitizedHtml {
  html: string;
  text: string;
  wordCount: number;
  links: ExtractedLink[];
  report: RemovalReport;
}

export interface SanitizeOptions {
  /** Rewrites a remote image URL to the signed proxy; omitted in tests and tools. */
  signImage?: (url: string) => string | null;
  /** Resolves a shortener through the safe fetcher (bounded and cached by the caller). */
  resolveRedirect?: (url: string) => Promise<string | null>;
  /** Most distinct shortened links resolved per article. Default 20. */
  maxRedirectLookups?: number;
}

const MAX_LINKS = 500;
const MAX_ANCHOR_CHARS = 300;

/**
 * Turns untrusted article HTML into HTML that is safe to show: allowlisted markup only,
 * trackers removed, links cleaned, images proxied. Never throws on bad markup.
 */
export async function sanitizeHtml(
  dirty: string | null | undefined,
  options: SanitizeOptions = {},
): Promise<SanitizedHtml> {
  const report: RemovalReport = {
    elementsRemoved: 0,
    trackersRemoved: 0,
    linksDecloaked: 0,
    paramsStripped: 0,
    embedsBlocked: 0,
  };
  if (!dirty?.trim()) return { html: '', text: '', wordCount: 0, links: [], report };

  // jsdom releases a parse's memory on a later event-loop turn; yielding here keeps tight
  // loops (reprocess sweeps, tests) from piling up thousands of parses' worth (~50 KB each).
  await new Promise<void>((resolve) => setImmediate(resolve));
  const { window, purify } = engine();
  const doc = window.document;

  // 1. Parse inertly (a template runs nothing and loads nothing) and tidy known patterns.
  const template = doc.createElement('template');
  template.innerHTML = dirty;
  prepare(template.content, doc, report);

  // 2. The allowlist.
  const clean = purify.sanitize(template.content, PURIFY_CONFIG);
  if (!clean) return { html: '', text: '', wordCount: 0, links: [], report };
  // DOMPurify lists the <body> it wraps node input in; that isn't content.
  report.elementsRemoved = purify.removed.filter(
    (r) => 'element' in r && r.element.nodeName !== 'BODY',
  ).length;

  // 3. Trackers, links, images on the already-safe tree.
  const pending = finish(clean, options, report);
  await resolveShortLinks(pending, options, report);

  // Edits to the tree can produce shapes a browser would read differently from how they
  // serialize (a <p> inside a <p>). One more pass over the serialized text makes the stored
  // HTML exactly what a browser will parse, and that pass is itself the allowlist.
  const staging = doc.createElement('div');
  staging.append(clean);
  // Parsed here in standards mode, like the reader's page: DOMPurify's own string parsing
  // uses quirks mode, where a <table> may sit inside a <p> and the result would drift.
  const again = doc.createElement('template');
  again.innerHTML = staging.innerHTML;
  const reparsed = purify.sanitize(again.content, PURIFY_CONFIG);
  const container = doc.createElement('div');
  if (reparsed) container.append(reparsed);
  // After the re-parse, which can split a link around a block and leave an empty piece.
  removeEmptyLinks(container);
  decorate(container);
  const text = plainText(container);
  const html = container.innerHTML;
  return {
    html: html.trim() ? html : '',
    text,
    wordCount: countWords(text),
    links: collectLinks(container),
    report,
  };
}

/** Pre-pass on the untrusted tree: lazy images, embeds, media, noscript fallbacks. */
function prepare(root: DocumentFragment, doc: Document, report: RemovalReport): void {
  for (const noscript of Array.from(root.querySelectorAll('noscript'))) {
    // Lazy-loading themes put the real image in <noscript> after a placeholder <img>. The
    // parser keeps <noscript> contents as text, so they are parsed once more (inertly) and
    // the result still goes through the allowlist below.
    const inner = doc.createElement('template');
    inner.innerHTML = noscript.textContent;
    const previous = noscript.previousElementSibling;
    const fallback = inner.content.querySelector('img');
    const isPlaceholder =
      previous?.nodeName === 'IMG' &&
      (LAZY_ATTRS.some((name) => previous.hasAttribute(name)) ||
        previous.getAttribute('src') === fallback?.getAttribute('src'));
    if (fallback && isPlaceholder) noscript.remove();
    else noscript.replaceWith(inner.content);
  }

  for (const img of Array.from(root.querySelectorAll('img'))) {
    const lazy = LAZY_ATTRS.map((name) => img.getAttribute(name)).find((v) => v);
    const src = img.getAttribute('src');
    if (lazy && (!src || src.startsWith('data:') || /blank|placeholder|lazy|spacer/i.test(src))) {
      img.setAttribute('src', lazy);
    }
    const lazySet = img.getAttribute('data-srcset') ?? img.getAttribute('data-lazy-srcset');
    if (lazySet && !img.getAttribute('srcset')) img.setAttribute('srcset', lazySet);
  }

  for (const iframe of Array.from(root.querySelectorAll('iframe'))) {
    const src = iframe.getAttribute('src') ?? iframe.getAttribute('data-src');
    const embed = src ? embedSource(src) : null;
    if (embed) {
      const player = doc.createElement('iframe');
      player.setAttribute('src', embed);
      player.setAttribute('title', iframe.getAttribute('title') ?? 'Embedded video');
      for (const dim of ['width', 'height']) {
        const value = iframe.getAttribute(dim);
        if (value && /^\d{1,4}$/.test(value)) player.setAttribute(dim, value);
      }
      player.setAttribute('allowfullscreen', '');
      player.setAttribute('sandbox', EMBED_SANDBOX);
      player.setAttribute('referrerpolicy', EMBED_REFERRER);
      iframe.replaceWith(player);
      continue;
    }
    report.embedsBlocked++;
    const target = httpUrl(src);
    iframe.replaceWith(
      target ? fallbackLink(iframe, target, `Embedded content from ${target.hostname}`) : '',
    );
  }

  // Players would contact the media host directly; offer a link instead.
  for (const media of Array.from(root.querySelectorAll('audio, video'))) {
    const src =
      media.getAttribute('src') ??
      Array.from(media.querySelectorAll('source'))
        .map((s) => s.getAttribute('src'))
        .find((s) => httpUrl(s));
    const target = httpUrl(src);
    const kind = media.nodeName === 'AUDIO' ? 'Audio' : 'Video';
    const name = target
      ? decodeURIComponent(target.pathname.split('/').pop() ?? '') || target.hostname
      : '';
    media.replaceWith(target ? fallbackLink(media, target, `${kind}: ${name}`) : '');
  }
}

/**
 * A plain link standing in for a removed player. Inline, so it is valid wherever the player
 * was; plain text inside an existing link, since links can't nest (a re-parse would move it).
 */
function fallbackLink(replaced: Element, target: URL, label: string): Node {
  const doc = replaced.ownerDocument;
  if (replaced.closest('a')) return doc.createTextNode(label);
  const a = doc.createElement('a');
  a.setAttribute('href', target.href);
  a.textContent = label;
  return a;
}

/** Privacy-mode player URL for YouTube and Vimeo embeds; null for everything else. */
export function embedSource(raw: string): string | null {
  const url = httpUrl(raw.startsWith('//') ? `https:${raw}` : raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const youtube = [
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
  ];
  if (youtube.includes(host)) {
    const id = /^\/embed\/([\w-]{6,20})$/.exec(url.pathname)?.[1];
    if (!id) return null;
    const start = url.searchParams.get('start');
    return `https://www.youtube-nocookie.com/embed/${id}${start && /^\d{1,6}$/.test(start) ? `?start=${start}` : ''}`;
  }
  if (host === 'player.vimeo.com') {
    const id = /^\/video\/(\d{1,12})$/.exec(url.pathname)?.[1];
    return id ? `https://player.vimeo.com/video/${id}?dnt=1` : null;
  }
  return null;
}

/** Post-pass on the sanitized tree. Returns links that need a network lookup to unwrap. */
function finish(
  root: DocumentFragment,
  options: SanitizeOptions,
  report: RemovalReport,
): HTMLAnchorElement[] {
  const keepImage = (raw: string): string | null => {
    if (isProxiedImage(raw)) return raw;
    const url = httpUrl(raw);
    if (!url) return null;
    return options.signImage ? options.signImage(url.href) : url.href;
  };

  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (
      isTrackerImageUrl(src) ||
      isPixelSized(img.getAttribute('width'), img.getAttribute('height'))
    ) {
      img.remove();
      report.trackersRemoved++;
      continue;
    }
    const next = keepImage(src);
    if (!next) {
      img.remove();
      continue;
    }
    img.setAttribute('src', next);
    const srcset = img.getAttribute('srcset');
    if (srcset) {
      const rewritten = rewriteSrcset(srcset, keepImage);
      if (rewritten) img.setAttribute('srcset', rewritten);
      else img.removeAttribute('srcset');
    }
    if (!img.hasAttribute('srcset')) img.removeAttribute('sizes');
  }

  for (const source of Array.from(root.querySelectorAll('source'))) {
    const srcset =
      source.parentElement?.nodeName === 'PICTURE' ? source.getAttribute('srcset') : null;
    const rewritten = srcset ? rewriteSrcset(srcset, keepImage) : '';
    if (!rewritten) {
      source.remove();
      continue;
    }
    for (const attr of Array.from(source.attributes)) {
      if (!['srcset', 'sizes', 'type', 'media'].includes(attr.name))
        source.removeAttribute(attr.name);
    }
    source.setAttribute('srcset', rewritten);
  }

  for (const cited of Array.from(root.querySelectorAll('[cite]'))) {
    if (!httpUrl(cited.getAttribute('cite'))) cited.removeAttribute('cite');
  }

  for (const iframe of Array.from(root.querySelectorAll('iframe'))) {
    if (!iframe.getAttribute('src')) iframe.remove();
  }

  const pending: HTMLAnchorElement[] = [];
  for (const a of Array.from(root.querySelectorAll('a'))) {
    const href = a.getAttribute('href');
    if (href && isTrackerLinkUrl(href)) {
      a.remove();
      report.trackersRemoved++;
      continue;
    }
    if (!href || !(httpUrl(href) || href.toLowerCase().startsWith('mailto:'))) {
      a.replaceWith(...Array.from(a.childNodes));
      continue;
    }
    setCleanHref(a, decloakOffline(href) ?? href, report, href);
    if (needsNetworkDecloak(a.getAttribute('href') ?? '')) pending.push(a);
  }
  return pending;
}

function setCleanHref(
  a: HTMLAnchorElement,
  target: string,
  report: RemovalReport,
  original: string,
): void {
  if (target !== original) report.linksDecloaked++;
  const { url, removed } = stripTrackingParams(target);
  report.paramsStripped += removed;
  a.setAttribute('href', url);
}

/** Unwraps shorteners via the caller's resolver: distinct URLs only, bounded per article. */
async function resolveShortLinks(
  pending: HTMLAnchorElement[],
  options: SanitizeOptions,
  report: RemovalReport,
): Promise<void> {
  const resolve = options.resolveRedirect;
  if (!resolve || pending.length === 0) return;
  const distinct = [...new Set(pending.map((a) => a.getAttribute('href') ?? ''))].slice(
    0,
    options.maxRedirectLookups ?? 20,
  );
  const resolved = new Map<string, string>();
  await Promise.all(
    distinct.map(async (url) => {
      const target = httpUrl(await resolve(url).catch(() => null));
      if (target && target.href !== url)
        resolved.set(url, decloakOffline(target.href) ?? target.href);
    }),
  );
  for (const a of pending) {
    const href = a.getAttribute('href') ?? '';
    const target = resolved.get(href);
    if (target) setCleanHref(a, target, report, href);
  }
}

/**
 * Fixed attributes added after the allowlist (which doesn't accept them from content):
 * links never hand the reader's page to the target, images and embeds load lazily.
 */
function decorate(root: HTMLElement): void {
  for (const a of Array.from(root.querySelectorAll('a[href]')))
    a.setAttribute('rel', 'noopener noreferrer');
  for (const img of Array.from(root.querySelectorAll('img'))) {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  }
  for (const iframe of Array.from(root.querySelectorAll('iframe')))
    iframe.setAttribute('loading', 'lazy');
}

/** Links whose only content was a removed tracker image are left empty: drop them. */
function removeEmptyLinks(root: HTMLElement): void {
  for (const a of Array.from(root.querySelectorAll('a'))) {
    if (!a.textContent.trim() && !a.querySelector('img, iframe, picture')) a.remove();
  }
}

function collectLinks(root: HTMLElement): ExtractedLink[] {
  const links = new Map<string, ExtractedLink>();
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    if (links.size >= MAX_LINKS) break;
    const normalized = canonicalUrl(a.getAttribute('href'));
    if (!normalized || links.has(normalized)) continue;
    const anchor = a.textContent.replace(/\s+/g, ' ').trim().slice(0, MAX_ANCHOR_CHARS);
    links.set(normalized, {
      normalizedUrl: normalized,
      targetDomain: registrableDomain(new URL(normalized).hostname),
      anchorText: anchor || null,
    });
  }
  return [...links.values()];
}

const BLOCKS =
  'p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption, td, th, br, hr, tr, summary';

/** Visible text with a space between blocks, so neighbouring paragraphs don't run together. */
function plainText(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const block of Array.from(copy.querySelectorAll(BLOCKS))) {
    block.before(' ');
    block.after(' ');
  }
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** Words for reading time; CJK characters count one each, since they have no spaces. */
export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const rest = text.replace(CJK, ' ').match(WORD)?.length ?? 0;
  return cjk + rest;
}

/** Minutes at an average 230 words per minute, at least 1 for any text. */
export function readingMinutes(wordCount: number): number {
  return wordCount === 0 ? 0 : Math.max(1, Math.round(wordCount / 230));
}
