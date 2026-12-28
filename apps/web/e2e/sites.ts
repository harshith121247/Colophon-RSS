import type { Page } from '@playwright/test';

export interface SampleArticle {
  title: string;
  html: string;
  author?: string;
  summary?: string;
  hoursAgo?: number;
}

let n = 0;
/** A website name nobody else in the test run uses. */
export const newHost = (name = 'site') =>
  `${name}${String((n += 1))}-${Math.random().toString(36).slice(2, 8)}.example.test`;

/** Puts a website with a feed on the test server's pretend internet. */
export async function addSite(
  page: Page,
  host: string,
  options: {
    titles?: string[];
    articles: SampleArticle[];
    broken?: boolean;
    feedUrl?: string;
    iconUrl?: string;
  },
) {
  const res = await page.request.post('/__test/site', { data: { host, ...options } });
  if (!res.ok()) throw new Error(await res.text());
}

export async function arrive(page: Page, host: string, article: SampleArticle) {
  const res = await page.request.post('/__test/arrive', { data: { host, articles: [article] } });
  if (!res.ok()) throw new Error(await res.text());
}

/** Calls the API as the page would: browsers always say which site a request comes from. */
export async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const origin = new URL(page.url()).origin;
  const res = await page.request.post(path, { data, headers: { origin } });
  if (!res.ok()) throw new Error(await res.text());
  return (await res.json()) as T;
}

/** Follows a website through the API, as the add-a-feed box does. */
export async function follow(page: Page, host: string, folderId?: string) {
  await post(page, '/api/subscriptions', { url: host, folderId: folderId ?? null });
}

export const articles = (count: number, topic = 'Article'): SampleArticle[] =>
  Array.from({ length: count }, (_, i) => ({
    title: `${topic} ${String(i + 1)}`,
    html: `<p>The text of ${topic.toLowerCase()} ${String(i + 1)}.</p><p>${'More words follow here. '.repeat(40)}</p>`,
  }));
