import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { PASSWORD, expect, expectAccessible, newEmail, signedIn, test, tokenFor } from './helpers';
import { addSite, articles, follow, newHost } from './sites';

const checks = [
  { id: 'fetching', name: 'Fetching feeds on time', ok: true, detail: '0 minutes behind' },
  { id: 'disk', name: 'Room on the disk', ok: false, detail: '9% free' },
];
async function makeAdmin(page: Page, email: string) {
  const res = await page.request.post('/__test/admin', { data: { email, checks } });
  if (!res.ok()) throw new Error(await res.text());
}

test('privacy and terms can be read by anybody, and are offered when signing up', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByRole('link', { name: 'privacy policy' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Terms' }).last().click();
  await expect(page.getByRole('heading', { name: 'Terms', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Report something' })).toBeVisible();
  await expectAccessible(page);
});

test('a reader takes their data with them, and has no admin page', async ({ page }) => {
  const host = newHost();
  await addSite(page, host, { titles: ['Take Me Along'], articles: articles(1, 'Kept') });
  const email = await signedIn(page);
  await follow(page, host);
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: 'Admin' })).toBeHidden();
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download my data' }).click();
  const file = await (await downloading).path();
  const data = JSON.parse(await readFile(file, 'utf8')) as {
    account: { email: string };
    feeds: { title: string }[];
  };
  expect(data.account.email).toBe(email);
  expect(data.feeds.map((f) => f.title)).toEqual(['Take Me Along']);
  await page.goto('/admin');
  await expect(page.getByText('There is nothing here for you.')).toBeVisible();
});

test('an admin sees how the server is, blocks an account and restarts a feed', async ({
  page,
  browser,
  baseURL,
}) => {
  const host = newHost();
  await addSite(page, host, { titles: ['Broken Bulletin'], articles: articles(1), broken: true });
  const stranger = newEmail();
  // Their browser: signed in, then suddenly not.
  const other = await browser.newContext(baseURL === undefined ? {} : { baseURL });
  await page.request.post('/api/auth/signup', { data: { email: stranger, password: PASSWORD } });
  const verify = `/api/auth/verify?token=${await tokenFor(page, stranger)}`;
  await other.request.get(verify);

  const email = await signedIn(page);
  await makeAdmin(page, email);
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Admin' }).click();
  await expect(page.getByText('1 thing needs a look')).toBeVisible();
  await expect(page.getByText('Room on the disk, needs a look')).toBeVisible();
  await expectAccessible(page);

  await page.getByLabel('Find by email').fill(stranger);
  await page.getByRole('button', { name: `Change ${stranger}` }).click();
  await page.getByLabel(/^Most feeds/).fill('7');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Block this account' }).click();
  await expect(page.getByRole('button', { name: 'Unblock' })).toBeVisible();
  expect((await other.request.get('/api/me')).status()).toBe(401);
  await other.close();

  await page.getByLabel('Find by name or address').fill(host);
  await page.getByRole('button', { name: 'Try again: Broken Bulletin' }).click();
  await expect(page.getByRole('button', { name: 'Stop: Broken Bulletin' })).toBeVisible();
});
