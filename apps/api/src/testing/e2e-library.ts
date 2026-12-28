// Sample websites for the browser tests. Articles go through the real sanitizer and the real
// "save" service, exactly as the content worker does it. Test-only.
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { SANITIZER_VERSION, createImageSigner, sanitizeHtml } from '@colophon/content';
import {
  DomainError,
  runImport,
  saveSanitizedEntry,
  type AuthContext,
  rollUpReading,
} from '@colophon/core';
import type { feeds } from '@colophon/db';
import { factories } from '@colophon/db/testing';
import type { LiveNotice } from '@colophon/contracts';
import type { Resolver } from '../feeds/resolve';
import { TEST_IMAGE_KEYS } from './app';

export interface SampleArticle {
  title: string;
  author?: string;
  html: string;
  summary?: string;
  hoursAgo?: number;
}

const signImage = createImageSigner(TEST_IMAGE_KEYS);

/** Websites by host name; "add a feed" finds these and nothing else. */
export function sampleSites(ctx: () => AuthContext, publish: (n: LiveNotice) => Promise<void>) {
  const hosts = new Map<string, { url: string; title: string }[]>();

  async function publishArticles(feedId: number, articles: SampleArticle[]) {
    const core = ctx();
    const now = core.clock.nowMs();
    const rows = await factories(core).entries(feedId, articles.length, (i) => {
      const a = articles[i];
      if (!a) throw new Error('no article');
      const at = new Date(now - (a.hoursAgo ?? 0) * 3_600_000);
      const key = createHash('sha256')
        .update(`${String(feedId)} ${a.title} ${String(now)}`)
        .digest('hex');
      return {
        identityKey: key,
        guid: key,
        contentHash: key,
        title: a.title,
        author: a.author ?? null,
        url: `https://site.example.test/${key.slice(0, 12)}`,
        contentHtml: null,
        sanitizerVersion: 0,
        publishedAt: at,
      };
    });
    for (const [i, row] of rows.entries()) {
      const a = articles[i];
      if (!a) continue;
      const content = await sanitizeHtml(a.html, { signImage });
      const summary = await sanitizeHtml(a.summary ?? null, { signImage });
      await saveSanitizedEntry(core, {
        entryId: row.id,
        contentHash: row.contentHash,
        sanitizerVersion: SANITIZER_VERSION,
        summaryHtml: summary.html || null,
        contentHtml: content.html || null,
        wordCount: content.wordCount,
        removalReport: content.report,
        links: content.links,
        requestExtraction: false,
        searchText: { summary: summary.text, body: content.text },
      });
    }
    return rows;
  }

  return {
    /** Puts a website on this pretend internet. Several titles mean several feeds. */
    async add(
      host: string,
      titles: string[],
      articles: SampleArticle[],
      extra: Partial<typeof feeds.$inferInsert> = {},
    ) {
      const found: { url: string; title: string }[] = [];
      const ids: number[] = [];
      for (const [i, title] of titles.entries()) {
        const feed = await factories(ctx()).feed({
          url: `https://${host}/feed${i === 0 ? '' : String(i)}.xml`,
          siteUrl: `https://${host}/`,
          title,
          lastSuccessAt: ctx().clock.now(),
          ...extra,
        });
        found.push({ url: feed.url, title });
        ids.push(feed.id);
        await publishArticles(feed.id, articles);
      }
      hosts.set(host, found);
      return ids;
    },
    /** A new article arrives in an existing feed, and everyone who follows it hears. */
    async arrive(host: string, article: SampleArticle) {
      const url = hosts.get(host)?.[0]?.url;
      const feed = await ctx().db.query.feeds.findFirst({
        where: (f, { eq }) => eq(f.url, url ?? ''),
      });
      if (!feed) throw new Error(`no feed at ${host}`);
      await publishArticles(feed.id, [article]);
      await publish({ type: 'entries', feedIds: [feed.id] });
    },
    /**
     * Moves one reader's follows, saved articles and return dates into the past, and does the
     * worker's nightly count. Articles that have arrived stay new.
     */
    async passTime(email: string, days: number) {
      const mine = sql`user_id = (select id from users where email = ${email})`;
      const ago = sql`make_interval(days => ${days}::int)`;
      await ctx().db.execute(
        sql`update subscriptions set created_at = created_at - ${ago} where ${mine}`,
      );
      await ctx().db.execute(
        sql`update entry_user_state set resurface_at = resurface_at - ${ago} where ${mine}`,
      );
      await rollUpReading(ctx());
    },
    resolver: {
      resolve(input) {
        const host = input.replace(/^https?:\/\//, '').split('/')[0] ?? '';
        const found = hosts.get(host);
        const exact = found?.find((f) => f.url === input);
        if (exact) return Promise.resolve({ kind: 'feed', feed: exact });
        const [only, ...others] = found ?? [];
        if (!only)
          return Promise.reject(
            new DomainError('invalid', 'We couldn’t find a feed at that address.'),
          );
        return Promise.resolve(
          others.length === 0
            ? { kind: 'feed', feed: only }
            : { kind: 'choices', feeds: [only, ...others] },
        );
      },
    } satisfies Resolver,
    /** Does the import worker's part: runs whatever uploads are waiting. */
    async runWaitingImports() {
      const waiting = await ctx().db.query.importJobs.findMany({
        where: (j, { eq }) => eq(j.status, 'pending'),
      });
      for (const { id } of waiting) {
        await runImport(ctx(), id, {
          resolve: (site) => {
            const url = hosts.get(new URL(site).host)?.[0]?.url;
            return Promise.resolve(
              url ? { url } : { error: 'We couldn’t find a feed at that address.' },
            );
          },
          onProgress: (p) => publish({ type: 'import', ...p }),
        });
      }
    },
  };
}
