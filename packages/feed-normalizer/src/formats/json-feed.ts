import { escapeText } from 'entities';
import { buildEntry, cleanTitle, type BuildContext, type RawEnclosure } from '../build';
import { LIMITS, type NormalizedEntry, type NormalizedFeed } from '../schema';
import { resolveUrl } from '../urls';

/**
 * JSON Feed 1.0 / 1.1 (https://jsonfeed.org). The document is third-party data, so every
 * field is read defensively: wrong types are ignored, never trusted.
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function authorName(obj: Json): string | null {
  const authors: unknown[] = Array.isArray(obj.authors) ? obj.authors : [];
  for (const a of [...authors, obj.author]) {
    if (isObject(a) && str(a.name)) return str(a.name);
  }
  return null;
}

/** Recognizes JSON Feed by its `version` URL. */
export function isJsonFeed(value: unknown): value is Json {
  return (
    isObject(value) &&
    typeof value.version === 'string' &&
    value.version.startsWith('https://jsonfeed.org/version/')
  );
}

export function readJsonFeed(doc: Json, feedUrl: string | null, ctx: BuildContext): NormalizedFeed {
  const base = str(doc.feed_url) ?? feedUrl;
  const feedAuthor = authorName(doc);
  const items = Array.isArray(doc.items) ? doc.items : [];
  const entries: NormalizedEntry[] = [];
  for (const item of items) {
    if (entries.length >= LIMITS.maxEntries) break;
    if (!isObject(item)) continue;
    const text = str(item.content_text);
    const attachments: RawEnclosure[] = (Array.isArray(item.attachments) ? item.attachments : [])
      .filter(isObject)
      .map((a) => ({
        url: str(a.url),
        mimeType: str(a.mime_type),
        length: num(a.size_in_bytes),
        duration: num(a.duration_in_seconds),
      }));
    const id = item.id;
    const built = buildEntry(
      {
        // Spec says string, but numbers are common in the wild.
        guid: typeof id === 'number' ? String(id) : str(id),
        url: str(item.url) ?? str(item.external_url),
        title: str(item.title),
        author: authorName(item) ?? feedAuthor,
        published: str(item.date_published),
        updated: str(item.date_modified),
        summaryHtml: str(item.summary) ? escapeText(str(item.summary) ?? '') : null,
        contentHtml:
          str(item.content_html) ??
          (text
            ? `<p>${escapeText(text)
                .replace(/\n{2,}/g, '</p><p>')
                .replace(/\n/g, '<br>')}</p>`
            : null),
        enclosures: attachments,
        base,
      },
      ctx,
    );
    if (built) entries.push(built);
  }
  return {
    format: 'json',
    title: cleanTitle(str(doc.title)),
    siteUrl: resolveUrl(str(doc.home_page_url), base),
    description: str(doc.description)?.slice(0, 10_000) ?? null,
    lang: str(doc.language)?.slice(0, 35) ?? null,
    iconUrl: resolveUrl(str(doc.icon) ?? str(doc.favicon), base),
    updatePeriodSeconds: null,
    entries,
  };
}
