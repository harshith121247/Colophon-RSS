import { expect, newEmail, signedIn, test, tokenFor } from './helpers';

const start = 'What do you like to read?';

test('a visitor sees the front page, and comes in with only an email address', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /Read what you love\.\s*Then be done\./,
  );
  // Every picture is there.
  for (const picture of await page.getByRole('img').all()) {
    await picture.scrollIntoViewIfNeeded();
    await expect
      .poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
  await page.getByRole('link', { name: 'Start reading, it’s free' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign in or create an account' })).toBeVisible();

  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription(/Enter your email address\./);
  const email = newEmail();
  await page.getByLabel('Email').fill(email);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeFocused();

  const token = await tokenFor(page, email);
  await page.goto(`/sign-in?token=${token}`);
  await expect(page.getByRole('heading', { name: start })).toBeVisible();
  await expect(page).toHaveURL('/');

  await page.goto(`/sign-in?token=${token}`);
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  await expect(page).toHaveURL('/sign-in');
});

test('come in with Google, or change your mind there', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveTitle('Pretend Google');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('You weren’t signed in.')).toBeVisible();

  await page.getByRole('link', { name: 'Continue with Google' }).click();
  const email = newEmail();
  await page.getByLabel('Account').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: start })).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await expect(page.getByLabel('Name (optional)')).toHaveValue('Ada');
});

test('without a password: add one, or delete the account, by email', async ({ page }) => {
  const email = newEmail();
  await page.request.post('/api/auth/link', { data: { email } });
  await page.goto(`/sign-in?token=${await tokenFor(page, email)}`);
  await expect(page.getByRole('heading', { name: start })).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByLabel('Current password')).toHaveCount(0);
  await page.getByRole('button', { name: 'Email me a link to add a password' }).click();
  await expect(page.getByText(`We sent a link to ${email}. It works for one hour.`)).toBeVisible();

  await page.getByRole('button', { name: 'Delete my account' }).click();
  await page.getByRole('button', { name: 'Email me the link' }).click();
  await expect(page.getByText('Nothing is deleted until you open it')).toBeVisible();
  await page.goto(`/delete-account?token=${await tokenFor(page, email)}`);
  await expect(page).toHaveURL('/delete-account');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByText('Your account and everything in it has been deleted.')).toBeVisible();
});

test('the front page is never kept in place of the app', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const kept = () =>
    page.evaluate(async () => (await (await caches.match('/'))?.text())?.includes('Then be done'));
  expect(await kept()).toBeUndefined();
  await signedIn(page);
  await page.goto('/');
  await expect.poll(kept).toBe(false);
});
