import { createHash } from 'node:crypto';
import { decodeHTML } from 'entities';
import { parseFeedDate } from './dates';
import { LIMITS, type Enclosure, type NormalizedEntry } from './schema';
import { absolutizeHtml } from './absolutize';
import { canonicalUrl, resolveUrl } from './urls';

/** Fields a format reader extracts before normalization. */
export interface RawEntry {
  guid: string | null;
  url: string | null;
  title: string | null;
  /** Title is HTML (Atom type="html"/"xhtml"): tags are stripped. */
  titleIsHtml?: boolean;
  author: string | null;
  published: string | null;
  updated: string | null;
  summaryHtml: string | null;
  contentHtml: string | null;
  enclosures: RawEnclosure[];
  /** Base for resolving relative URLs (xml:base or the feed URL). */
  base: string | null;
  /** An explicitly declared xml:base for the content, if any; wins over the entry URL. */
  htmlBase?: string | null;
}

export interface RawEnclosure {
  url: string | null;
  mimeType: string | null;
  length: string | number | null;
  duration: string | number | null;
}

export interface BuildContext {
  fetchedAt: Date;
}

/** Dates more than this far past the fetch time are treated as wrong and clamped. */
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;

/** Empty or whitespace-only strings count as missing. */
function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? null : trimmed;
}

function clip(value: string | null, max: number): string | null {
  if (value === null) return null;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * Plain-text title: tags stripped, whitespace collapsed. Feeds often double-escape
 * (`Q&amp;amp;A`), so a leftover entity is decoded once more.
 */
export function cleanTitle(raw: string | null, isHtml = false): string | null {
  if (raw === null) return null;
  let value = isHtml ? raw.replace(/<[^>]*>/g, ' ') : raw;
  if (/&(?:[a-z][a-z0-9]{1,31}|#\d{1,7}|#x[0-9a-f]{1,6});/i.test(value)) value = decodeHTML(value);
  value = value.replace(/\s+/g, ' ').trim();
  return value === '' ? null : clip(value, LIMITS.maxTitleChars);
}

/** `1:02:03`, `62:03`, or plain seconds → seconds. */
export function parseDuration(raw: string | number | null): number | null {
  if (raw === null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  const parts = raw.trim().split(':');
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p)))
    return null;
  return Math.round(parts.reduce((total, p) => total * 60 + Number(p), 0));
}

function parseLength(raw: string | number | null): number | null {
  if (raw === null) return null;
  const n = typeof raw === 'number' ? raw : Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function buildEnclosures(raw: RawEnclosure[], base: string | null): Enclosure[] {
  const seen = new Set<string>();
  const out: Enclosure[] = [];
  for (const e of raw) {
    const url = resolveUrl(e.url, base);
    if (!url || url.length > LIMITS.maxUrlChars || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      mimeType: clip(blankToNull(e.mimeType), 200),
      lengthBytes: parseLength(e.length),
      durationSeconds: parseDuration(e.duration),
    });
    if (out.length >= LIMITS.maxEnclosures) break;
  }
  return out;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/**
 * Stable per-feed identity: the GUID if the feed gives one, else the canonical URL, else a
 * hash of title and date (and content, when even the title is missing). The prefix records
 * which rule applied, so two rules can never collide.
 */
export function entryIdentity(entry: {
  guid: string | null;
  canonicalUrl: string | null;
  title: string | null;
  publishedAt: string | null;
  publishedAtEstimated: boolean;
  contentHtml: string | null;
  summaryHtml: string | null;
}): string {
  if (entry.guid) return `g:${entry.guid}`;
  if (entry.canonicalUrl) return `u:${entry.canonicalUrl}`;
  const date = entry.publishedAtEstimated ? '' : (entry.publishedAt ?? '');
  const body = entry.title ? '' : (entry.contentHtml ?? entry.summaryHtml ?? '').slice(0, 2000);
  return `h:${hash(`${entry.title ?? ''}\n${date}\n${body}`)}`;
}

export function buildEntry(raw: RawEntry, ctx: BuildContext): NormalizedEntry | null {
  const guid = clip(blankToNull(raw.guid?.replace(/\s+/g, ' ')), LIMITS.maxUrlChars);
  const url = resolveUrl(raw.url, raw.base);
  const safeUrl = url && url.length <= LIMITS.maxUrlChars ? url : null;
  const title = cleanTitle(raw.title, raw.titleIsHtml);
  // Relative links inside the article: declared xml:base, else the article's own address
  // (right for "image next to this post"), else the feed's.
  const htmlBase = raw.htmlBase ?? safeUrl ?? raw.base;
  const contentHtml = clip(
    raw.contentHtml === null ? null : absolutizeHtml(raw.contentHtml, htmlBase),
    LIMITS.maxHtmlChars,
  );
  const summaryHtml = clip(
    raw.summaryHtml === null ? null : absolutizeHtml(raw.summaryHtml, htmlBase),
    LIMITS.maxHtmlChars,
  );
  // An entry with nothing to show or identify is noise.
  if (!guid && !safeUrl && !title && !contentHtml && !summaryHtml) return null;

  const published = parseFeedDate(raw.published);
  const updated = parseFeedDate(raw.updated);
  let when = published ?? updated;
  let estimated = when === null;
  const limit = ctx.fetchedAt.getTime() + FUTURE_TOLERANCE_MS;
  if (when && when.getTime() > limit) {
    when = ctx.fetchedAt;
    estimated = true;
  }
  const updatedAt = updated && updated.getTime() <= limit ? updated : null;

  const canonical = canonicalUrl(safeUrl);
  const publishedAt = when?.toISOString() ?? null;
  const entry = {
    guid,
    url: safeUrl,
    canonicalUrl: canonical && canonical.length <= LIMITS.maxUrlChars ? canonical : null,
    title,
    author: cleanTitle(raw.author),
    publishedAt,
    updatedAt: updatedAt?.toISOString() ?? null,
    publishedAtEstimated: estimated,
    summaryHtml,
    contentHtml,
    enclosures: buildEnclosures(raw.enclosures, raw.base),
  };
  return { identityKey: entryIdentity(entry), ...entry };
}

/** `<ttl>` in minutes, or `sy:updatePeriod` × `sy:updateFrequency`, as seconds. */
export function updatePeriodSeconds(
  ttlMinutes: string | null,
  syPeriod: string | null,
  syFrequency: string | null,
): number | null {
  const ttl = ttlMinutes ? Number(ttlMinutes.trim()) : Number.NaN;
  if (Number.isFinite(ttl) && ttl > 0 && ttl < 525_600) return Math.round(ttl * 60);
  const periods: Record<string, number> = {
    hourly: 3600,
    daily: 86_400,
    weekly: 604_800,
    monthly: 2_592_000,
    yearly: 31_536_000,
  };
  const period = syPeriod ? periods[syPeriod.trim().toLowerCase()] : undefined;
  if (!period) return null;
  const frequency = syFrequency ? Number(syFrequency.trim()) : 1;
  const times = Number.isFinite(frequency) && frequency >= 1 ? frequency : 1;
  return Math.round(period / times);
}
