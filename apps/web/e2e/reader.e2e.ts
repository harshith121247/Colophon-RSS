import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, signedIn, test } from './helpers';
import { addSite, arrive, articles, follow, newHost, post } from './sites';

const row = (page: Page, title: string) =>
  page.locator('.row').filter({ has: page.locator('.row-title').getByText(title) });
const side = (page: Page, name: string | RegExp) =>
  page.getByRole('navigation', { name: 'Your feeds' }).getByRole('button', { name });
const finder = (page: Page) =>
  page.getByRole('searchbox', { name: 'Search by topic, website or link' });
const toast = (page: Page) => page.getByRole('status').filter({ hasText: /./ });
const more = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
};

/** A signed-in reader following one website with `count` articles; the newest has the highest number. */
async function library(page: Page, count: number, title = 'Field Day') {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { titles: [title], articles: articles(count) });
  await follow(page, host);
  await page.goto('/');
  await expect(page.locator('.row').first()).toBeVisible();
  return host;
}

test('follow a website, read it to the end, star, and undo: by keyboard alone', async ({
  page,
}) => {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { titles: ['Field Day'], articles: articles(3) });

  await expect(page.getByRole('heading', { name: 'What do you like to read?' })).toBeVisible();
  await expect(finder(page)).toBeFocused();
  await page.keyboard.type(host);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.row')).toHaveCount(3);
  await expect(side(page, /Field Day/)).toContainText('3');

  await page.keyboard.press('j');
  await expect(row(page, 'Article 3')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Article 3' })).toBeFocused();
  await expect(page.locator('.prose')).toContainText('The text of article 3.');

  await page.keyboard.press('s');
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Starred' })).toBeVisible();
  await expect(toast(page).filter({ hasText: 'Starred' })).toBeVisible();
  await page.keyboard.press('u');
  await expect(toast(page).filter({ hasText: 'Undone: ' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Star', exact: true })).toBeVisible();

  await page.keyboard.press('j');
  await expect(page.getByRole('heading', { name: 'Article 2' })).toBeFocused();
  await page.keyboard.press('j');
  await expect(page.getByRole('heading', { name: 'Article 1' })).toBeFocused();
  await expect(page.locator('.prose')).toBeVisible();
  await page.keyboard.press('j');
  await expect(
    page.getByRole('heading', { name: 'That’s it, you’ve caught up with everything.' }),
  ).toBeVisible();
  await expect(page.getByRole('list', { name: 'What you opened today' })).toBeVisible();
  await expect(page.getByText('Nothing unread')).toBeVisible();
  await expectAccessible(page);
});

test('every article has something beside it: its photo, or its website’s icon', async ({
  page,
}) => {
  await library(page, 3);
  await expect(page.locator('.row .thumb')).toHaveCount(3);
  await expect(page.locator('.row .thumb-icon').first()).toContainText('F');
});

test('articles that were skipped are never called caught up', async ({ page }) => {
  await library(page, 3);
  await row(page, 'Article 1').click();
  await expect(page.locator('.prose')).toBeVisible();
  await page.keyboard.press('j');
  await expect(
    toast(page).filter({ hasText: 'That was the last one. 2 articles are still unread' }),
  ).toBeVisible();
  await expect(page.locator('.row')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: /caught up/ })).toBeHidden();
});

test('back returns to the same list, with what was read still in its place', async ({ page }) => {
  await library(page, 4);
  await row(page, 'Article 3').click();
  await expect(page.locator('.prose')).toBeVisible();
  await page.goBack();
  await expect(page.locator('.row')).toHaveCount(4);
  await expect(row(page, 'Article 3')).not.toHaveAttribute('data-unread');
  await expect(row(page, 'Article 4')).toHaveAttribute('data-unread');
  // A reload starts afresh: only what is unread.
  await page.reload();
  await expect(page.locator('.row')).toHaveCount(3);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('.row')).toHaveCount(4);
});

test('mark all as read adds nothing to the shelf, and undo brings everything back', async ({
  page,
}) => {
  await library(page, 5);
  await page.keyboard.press('Shift+A');
  await expect(page.getByRole('heading', { name: /caught up with everything/ })).toBeVisible();
  await expect(page.getByRole('list', { name: 'What you opened today' })).toBeHidden();
  await expect(toast(page).filter({ hasText: 'Marked 5 articles as read' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.row')).toHaveCount(5);
});

test('a busy day puts the longest reads on the shelf and the rest in a pile', async ({ page }) => {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { articles: articles(12) });
  await follow(page, host);
  // New subscriptions start with 10 unread; the tab with everything shows all 12.
  await page.goto('/?show=all');
  await expect(page.locator('.row').first()).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('Enter');
  for (let n = 12; n > 1; n -= 1) {
    await expect(
      page.getByRole('heading', { name: `Article ${String(n)}`, exact: true }),
    ).toBeFocused();
    await expect(page.locator('.prose')).toContainText(`article ${String(n)}.`);
    await page.keyboard.press('j');
  }
  await expect(page.locator('.prose')).toContainText('article 1.');
  await page.goto('/');
  const shelf = page.getByRole('list', { name: 'What you opened today' });
  await expect(shelf.getByRole('listitem')).toHaveCount(8);
  await shelf.getByRole('button', { name: '5 shorter reads: show the full list' }).click();
  await expect(page.getByRole('button', { name: 'Hide the list' })).toBeVisible();
});

test('a website with several feeds asks which one; a wrong address explains itself', async ({
  page,
}) => {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { titles: ['Everything', 'Comments'], articles: articles(1) });
  await finder(page).fill('nothing.example.test');
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'couldn’t find a feed' })).toBeVisible();
  await finder(page).fill(host);
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'This website has 2 feeds. Which one?' }),
  ).toBeFocused();
  await page.getByRole('button', { name: /Comments/ }).click();
  await expect(side(page, /Comments/)).toBeVisible();
});

test('folders, names, tags and stopping, each undoable', async ({ page }) => {
  await library(page, 2);
  await more(page, 'New folder');
  await page.getByRole('dialog').getByLabel('Name').fill('Morning');
  await page.keyboard.press('Enter');
  await expect(side(page, /^Morning/)).toBeVisible();

  await side(page, /Field Day/).click();
  await expect(page.getByRole('heading', { name: 'Field Day', level: 1 })).toBeVisible();
  await more(page, 'Name and folder');
  await page.getByRole('dialog').getByLabel('Name').fill('Hedgerows');
  await page.getByRole('dialog').getByLabel('Folder').selectOption('Morning');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Hedgerows', level: 1 })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Morning' })).toContainText('Hedgerows');

  await page.locator('.row').first().click();
  await expect(page.locator('.prose')).toBeVisible();
  await page.keyboard.press('t');
  await page.getByLabel('New tag').fill('winter');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('checkbox', { name: 'winter' })).toBeChecked();
  await page.getByRole('button', { name: 'Save tags' }).click();
  await expect(page.getByText('Tagged winter')).toBeVisible();
  await page.keyboard.press('Escape');
  await side(page, 'winter').click();
  await expect(page.locator('.row')).toHaveCount(1);

  await side(page, /Hedgerows/).click();
  await more(page, 'Stop following');
  await expect(toast(page).filter({ hasText: 'Stopped following Hedgerows' })).toBeVisible();
  await expect(side(page, /Hedgerows/)).toBeHidden();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(side(page, /Hedgerows/)).toBeVisible();
});

test('move in from another reader, and out again', async ({ page }) => {
  await signedIn(page);
  const [a, b] = [newHost(), newHost()];
  await addSite(page, a, { titles: ['Slow Query Log'], articles: articles(2) });
  await addSite(page, b, { titles: ['Kettle and Crumb'], articles: articles(1) });
  const opml = `<opml version="2.0"><body><outline text="Tech"><outline type="rss" text="Slow Query Log" xmlUrl="https://${a}/feed.xml"/></outline><outline type="rss" text="Kettle" xmlUrl="https://${b}/feed.xml"/></body></opml>`;
  await page.getByLabel('Choose a file to import').setInputFiles({
    name: 'feeds.opml',
    mimeType: 'text/x-opml',
    buffer: Buffer.from(opml),
  });
  await expect(page.getByRole('list', { name: 'Tech' })).toContainText('Slow Query Log');
  await expect(page.locator('.row')).toHaveCount(3);

  await page.goto('/settings');
  await expect(page.getByText('Import finished')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export my feeds' }).click();
  const text = await readFile(await (await download).path(), 'utf8');
  expect(text).toContain(`https://${a}/feed.xml`);
  expect(text).toContain('Tech');
});

test('search as you type, see mistakes marked, and keep a search as a smart folder', async ({
  page,
}) => {
  await library(page, 3);
  await page.keyboard.press('/');
  await page.keyboard.type('is:read colour:blue');
  const box = page.getByRole('searchbox', { name: 'Search your articles' });
  await expect(box).toHaveValue('is:read colour:blue');
  await expect(page.locator('.search-problem mark')).toBeVisible();
  await expectAccessible(page);
  await box.fill('title:"article 2"');
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(row(page, 'Article 2')).toBeVisible();

  await page.getByRole('button', { name: 'Save as a smart folder' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('The second');
  await dialog.getByLabel('Search').fill('title:(');
  await expect(dialog.locator('mark')).toBeVisible();
  await dialog.getByLabel('Search').fill('title:"article 2"');
  await expect(dialog.locator('mark')).toBeHidden();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'The second', level: 1 })).toBeVisible();
  await expect(side(page, /The second/)).toContainText('1');
  await expect(page.locator('.row')).toHaveCount(1);
});

test('new articles are offered, not pushed in while you read', async ({ page }) => {
  const host = await library(page, 2);
  // The live connection opens just after the page does.
  await page.waitForTimeout(500);
  await arrive(page, host, { title: 'Just in', html: '<p>News.</p>' });
  await expect(side(page, /Field Day/)).toContainText('3');
  await expect(page.locator('.row')).toHaveCount(2);
  await page.getByRole('button', { name: /New articles have arrived/ }).click();
  await expect(row(page, 'Just in')).toBeVisible();
});

test('the command menu goes anywhere and shortcuts are listed', async ({ page }) => {
  await library(page, 2);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('field');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Field Day', level: 1 })).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(page.getByRole('heading', { name: 'Starred', level: 1 })).toBeVisible();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('a feed that stopped working says so in plain words', async ({ page }) => {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { titles: ['Gone Quiet'], articles: articles(1), broken: true });
  await follow(page, host);
  await page.goto('/');
  await side(page, /Gone Quiet/).click();
  await expect(page.getByRole('button', { name: /Try (it )?(again|now)/ })).toBeVisible();
  await expectAccessible(page);
});

test('another reader’s article can’t be opened by guessing its number', async ({
  page,
  browser,
}) => {
  await library(page, 1);
  await row(page, 'Article 1').click();
  const address = new URL(page.url());
  const other = await browser.newContext({ baseURL: address.origin });
  const stranger = await other.newPage();
  await signedIn(stranger);
  await stranger.goto(address.pathname + address.search);
  await expect(stranger.getByRole('heading', { name: 'We can’t show this article' })).toBeVisible();
  await other.close();
});

test('no serious accessibility problems in the reader, light or dark, wide or narrow', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await library(page, 4);
  await post(page, '/api/folders', { name: 'Morning' });
  await page.reload();
  await expect(page.locator('.row').first()).toBeVisible();
  await expectAccessible(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Your feeds' })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await page.locator('.row').first().click();
  await expect(page.locator('.prose')).toBeVisible();
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('t');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAccessible(page);
});
