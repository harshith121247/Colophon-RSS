import type { Page } from '@playwright/test';
import { expect, expectAccessible, signedIn, test } from './helpers';
import { addSite, articles, follow, newHost, post } from './sites';

async function later(page: Page, email: string, days: number) {
  const res = await page.request.post('/__test/later', { data: { email, days } });
  if (!res.ok()) throw new Error(await res.text());
}

/** Waits until the app has recorded an opening: only once the text is there, not just the title. */
async function opening(page: Page, act: () => Promise<void>) {
  const recorded = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/entries/state') &&
      (r.request().postDataJSON() as { action: string }).action === 'open',
  );
  await act();
  expect((await recorded).ok()).toBe(true);
}

test('saved articles come back: keep one, read one, let one go, by keyboard too', async ({
  page,
}) => {
  const host = newHost();
  await addSite(page, host, { titles: ['Slow News'], articles: articles(3, 'Essay') });
  const email = await signedIn(page);
  await follow(page, host);
  await page.goto('/');
  const rows = page.locator('.row');
  await expect(rows).toHaveCount(3);
  const sidebar = page.getByRole('navigation', { name: 'Your feeds' });
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('j');
    await page.keyboard.press('b');
    await expect(rows.nth(i)).toContainText('Saved');
  }
  await expect(sidebar.getByRole('button', { name: /Worth another look/ })).toBeHidden();

  await later(page, email, 4);
  await page.reload();
  await sidebar.getByRole('button', { name: /Worth another look 3 waiting/ }).click();
  await expect(page.getByRole('heading', { name: 'Worth another look', level: 1 })).toBeVisible();
  await expect(rows).toHaveCount(3);
  await expectAccessible(page);

  await page.getByRole('button', { name: /^Keep.*: Essay 3$/ }).click();
  await expect(page.getByText('Kept. It comes back in a week.')).toBeVisible();
  await page.getByRole('button', { name: 'Let go: Essay 2' }).click();
  await expect(page.getByText('Let go. It’s no longer in Saved.')).toBeVisible();
  await opening(page, () => page.getByRole('button', { name: 'Read: Essay 1' }).click());
  await expect(page.getByRole('heading', { name: 'Essay 1' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Kept. It comes back in a week.')).toHaveCount(2);
  await expect(sidebar.getByRole('button', { name: /Worth another look \d/ })).toBeHidden();

  // One undo each: the one opened, then the one let go.
  await page.keyboard.press('u');
  await expect(page.getByRole('button', { name: /^Keep.*: Essay 1$/ })).toBeVisible();
  await page.keyboard.press('u');
  await expect(page.getByRole('button', { name: /^Keep.*: Essay 2$/ })).toBeVisible();
  await expect(rows).toHaveCount(2);
  await page.keyboard.press('j');
  await page.keyboard.press('l');
  await expect(page.getByText('Kept. It comes back in a week.')).toHaveCount(1);
});

test('the third time asks for good, and it can be turned off', async ({ page }) => {
  const host = newHost();
  await addSite(page, host, { articles: articles(1, 'Poem') });
  const email = await signedIn(page);
  await follow(page, host);
  await page.goto('/');
  await page.locator('.row').first().waitFor();
  await page.keyboard.press('j');
  await page.keyboard.press('b');
  await expect(page.locator('.row')).toContainText('Saved');
  for (const days of [4, 8]) {
    await later(page, email, days);
    await page.goto('/?view=due');
    await page.getByRole('button', { name: /^Keep.*: Poem 1$/ }).click();
    await expect(page.getByText(/Kept\. It comes back/)).toBeVisible();
  }
  await later(page, email, 22);
  await page.goto('/?view=due');
  await expect(page.getByText('This was its last time back.')).toBeVisible();

  await page.goto('/settings');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('group', { name: 'Bring them back' }).getByLabel('Never').check();
  await saved;
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Worth another look/ })).toBeHidden();
});

test('tidy up: stop, move or keep feeds that are never opened, each undoable', async ({ page }) => {
  const [noisy, quiet, dead, loved] = [newHost(), newHost(), newHost(), newHost()];
  await addSite(page, noisy, { titles: ['Noisy Daily'], articles: articles(15, 'Noise') });
  await addSite(page, quiet, { titles: ['Quiet Weekly'], articles: articles(12, 'Quiet') });
  await addSite(page, dead, { titles: ['Gone Quiet'], articles: articles(1), broken: true });
  await addSite(page, loved, { titles: ['Loved Blog'], articles: articles(12, 'Love') });
  const email = await signedIn(page);
  await post(page, '/api/folders', { name: 'Sometimes' });
  for (const host of [noisy, quiet, dead, loved]) await follow(page, host);
  await page.goto('/');
  await page
    .getByRole('button', { name: /Loved Blog/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Loved Blog', level: 1 })).toBeVisible();
  await opening(page, () => page.locator('.row').first().click());
  for (let i = 0; i < 5; i += 1) {
    await expect(page.locator('article h1')).toHaveText(`Love ${String(12 - i)}`);
    await opening(page, () => page.keyboard.press('j'));
  }
  await page.keyboard.press('Escape');
  await later(page, email, 40);

  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page.getByRole('heading', { name: '3 feeds you may not need' })).toBeVisible();
  await expect(page.getByText('15 articles in the last 3 months. You opened none.')).toBeVisible();
  await expect(page.getByText('This website has stopped answering.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Loved Blog 12 6/ })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Stop following Noisy Daily' }).click();
  await expect(page.getByRole('heading', { name: '2 feeds you may not need' })).toBeFocused();
  await page.getByRole('button', { name: 'Move Quiet Weekly' }).click();
  await page.getByRole('menuitem', { name: 'Sometimes' }).click();
  await expect(page.getByRole('list', { name: 'Sometimes' })).toContainText('Quiet Weekly');
  await page.getByRole('button', { name: 'Keep it: Gone Quiet' }).click();
  await expect(page.getByRole('heading', { name: 'Nothing to tidy' })).toBeVisible();

  for (const heading of ['One feed you may not need', '2 feeds you may not need']) {
    await page.keyboard.press('u');
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  }
  await expect(page.getByRole('list', { name: 'Sometimes' })).not.toContainText('Quiet Weekly');
});
