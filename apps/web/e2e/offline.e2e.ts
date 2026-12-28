import type { BrowserContext, Page } from '@playwright/test';
import { expect, expectAccessible, signedIn, test } from './helpers';
import { addSite, articles, follow, newHost } from './sites';

/** Addresses of everything kept on this device from the reader's own library. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    if (!(await caches.has('colophon-library-v1'))) return [];
    const cache = await caches.open('colophon-library-v1');
    return (await cache.keys()).map((r) => new URL(r.url).pathname);
  });

async function keptLibrary(page: Page) {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { titles: ['Field Day'], articles: articles(3) });
  await follow(page, host);
  await page.goto('/');
  await expect(page.locator('.row')).toHaveCount(3);
  await expect
    .poll(async () => (await kept(page)).filter((p) => /entries\/\d/.test(p)).length, {
      timeout: 15_000,
    })
    .toBe(3);
}

const row = (page: Page, title: string) =>
  page.locator('.row').filter({ has: page.locator('.row-title').getByText(title) });

/** Turning the network off also covers the service worker, as pulling a cable would. */
const offline = (context: BrowserContext, off: boolean) => context.setOffline(off);

test('a new reader gets a short guide once, on any device', async ({ page }) => {
  await signedIn(page);
  await expect(page.getByRole('region', { name: 'Getting started' })).toBeHidden();
  const host = newHost();
  await addSite(page, host, { articles: articles(2) });
  await follow(page, host);
  await page.goto('/');
  const guide = page.getByRole('region', { name: 'Getting started' });
  await expect(guide.getByRole('listitem')).toHaveCount(3);
  await expectAccessible(page);
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await guide.getByRole('button', { name: 'Got it' }).click();
  await expect(guide).toBeHidden();
  await saved;
  await page.reload();
  await expect(page.locator('.row')).toHaveCount(2);
  await expect(guide).toBeHidden();
});

test('it can be installed like an app', async ({ page }) => {
  await page.goto('/login');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = (await (await page.request.get(href ?? '')).json()) as {
    name: string;
    display: string;
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  expect(manifest).toMatchObject({ name: 'Colophon', display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons) {
    const res = await page.request.get(icon.src);
    expect(res.headers()['content-type']).toBe('image/png');
  }
});

test('recent articles open without a connection, and what was read is sent later', async ({
  page,
  context,
}) => {
  await keptLibrary(page);
  await offline(context, true);
  await page.goto('/');
  await expect(page.getByText('You’re offline.')).toBeVisible();
  await expect(page.locator('.row')).toHaveCount(3);
  // Never opened before: it was kept because it was near the top of the list.
  await row(page, 'Article 2').click();
  await expect(page.locator('.prose')).toContainText('The text of article 2.');
  await page.getByRole('toolbar').getByRole('button', { name: 'Star' }).click();
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Starred' })).toBeVisible();

  const sent = page.waitForResponse((r) => r.url().endsWith('/api/entries/state') && r.ok());
  await offline(context, false);
  await sent;
  await expect(page.getByText('You’re offline.')).toBeHidden();
  await page.goto('/?view=starred');
  await expect(row(page, 'Article 2')).toBeVisible();
});

test('signing out leaves no article on the device', async ({ page, context }) => {
  await keptLibrary(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/login');
  expect(await kept(page)).toEqual([]);
  await offline(context, true);
  await page.goto('/').catch(() => undefined);
  await expect(page.getByText('Article 2')).toBeHidden();
});

test('a session ended elsewhere also clears the device', async ({ page, context }) => {
  await keptLibrary(page);
  await context.clearCookies();
  await page.getByRole('button', { name: 'Starred' }).first().click();
  await expect(page).toHaveURL('/login?ended=1');
  await expect.poll(() => kept(page)).toEqual([]);
});
