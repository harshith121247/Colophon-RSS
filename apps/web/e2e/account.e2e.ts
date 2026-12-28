import { PASSWORD, expect, expectAccessible, newEmail, signedIn, test, tokenFor } from './helpers';

test('sign up, confirm the email, sign out and back in, by keyboard alone', async ({ page }) => {
  const email = newEmail();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Use a password instead' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'Create an account' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

  await page.getByLabel('Email').focus();
  await page.keyboard.type(email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeFocused();

  // Signing in too early explains what to do.
  await page.goto('/login/password');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'isn’t confirmed yet' })).toBeFocused();

  await page.goto(`/api/auth/verify?token=${await tokenFor(page, email)}`);
  await expect(page.getByText('Your email is confirmed. Welcome to Colophon.')).toBeVisible();
  await expect(page).toHaveURL('/');

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/login');

  await page.goto('/login/password');
  await page.getByLabel('Email').focus();
  await page.keyboard.type(email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'What do you like to read?' })).toBeVisible();
});

test('forms point at the problem and never put a password in the address', async ({ page }) => {
  await page.goto('/signup');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription('Enter your email address.');
  await page.getByLabel('Email').fill('ada@example.test');
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(
    /Use at least 10 characters\. This has 5\./,
  );
  // Refused by the server, not the page: a common password.
  await page.getByLabel('Password', { exact: true }).fill('password1234');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'too common' })).toBeFocused();
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
  expect(page.url()).not.toContain('password');
});

test('a wrong password says so and leaves you on the page', async ({ page }) => {
  await page.goto('/login/password');
  await page.getByLabel('Email').fill(newEmail());
  await page.getByLabel('Password', { exact: true }).fill('not the password');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Incorrect email or password.')).toBeVisible();
  await expect(page).toHaveURL('/login/password');
});

test('reset a forgotten password; the link works once', async ({ page }) => {
  const email = await signedIn(page);
  // Leave the reader first: it would notice the missing session and move on by itself.
  await page.goto('about:blank');
  await page.context().clearCookies();
  await page.goto('/login/password');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

  const token = await tokenFor(page, email);
  await page.goto(`/reset-password?token=${token}`);
  await expect(page).toHaveURL('/reset-password');
  await page.getByLabel('New password', { exact: true }).fill('a fresh long passphrase');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Your password is changed.')).toBeVisible();

  await page.goto(`/reset-password?token=${token}`);
  await page.getByLabel('New password', { exact: true }).fill('another long passphrase');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This link is invalid or has expired.')).toBeVisible();
});

test('a used confirmation link explains itself', async ({ page }) => {
  await page.goto('/api/auth/verify?token=bogus');
  await expect(page).toHaveURL('/login?verify=invalid');
  await expect(page.getByText('That confirmation link has expired')).toBeVisible();
});

test('reading settings apply at once, survive a reload, and are there before the page draws', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/settings');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('radio', { name: 'Dark' }).check();
  await saved;
  const savedSize = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('radio', { name: 'Largest' }).check();
  await savedSize;
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  const response = await page.reload();
  expect(await response?.text()).toMatch(/<html[^>]*data-theme="dark"[^>]*data-text="largest"/);
  await expect(page.getByRole('radio', { name: 'Largest' })).toBeChecked();
});

test('it starts light, even on a dark device, until the reader chooses otherwise', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.goto('/login');
  expect(await paper()).toBe('rgb(255, 255, 255)');
  await signedIn(page);
  expect(await paper()).toBe('rgb(255, 255, 255)');
  await page.goto('/settings');
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.getByRole('radio', { name: 'Same as my device' }).check();
  await expect.poll(paper).toBe('rgb(23, 24, 26)');
});

test('a setting stays where it was put, without jumping back for a moment', async ({ page }) => {
  await signedIn(page);
  await page.goto('/settings');
  // Read in the same breath as the click: later, a slow computer has long caught up.
  const chosen = await page.getByRole('radio', { name: 'Dark' }).evaluate((radio) => {
    (radio as HTMLInputElement).click();
    return (radio as HTMLInputElement).checked;
  });
  expect(chosen).toBe(true);
});

test('a setting that cannot be saved goes back and says so', async ({ page }) => {
  await signedIn(page);
  await page.goto('/settings');
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.route('**/api/me', (route) =>
    route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  );
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.getByText('That wasn’t saved.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('change the name and the password', async ({ page }) => {
  await signedIn(page);
  await page.goto('/settings');
  await page.getByLabel('Name (optional)').fill('Ada');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByLabel('Current password', { exact: true }).fill('wrong password');
  await page.getByLabel('New password', { exact: true }).fill('a fresh long passphrase');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Your current password is incorrect.')).toBeVisible();
  await page.getByLabel('Current password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Changed. Your other devices have been signed out.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Name (optional)')).toHaveValue('Ada');
});

test('deleting the account asks for the password, then it is gone', async ({ page }) => {
  const email = await signedIn(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByLabel('Your password', { exact: true })).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Your account and everything in it has been deleted.')).toBeVisible();
  await page.goto('/login/password');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Incorrect email or password.')).toBeVisible();
});

test('a session ended elsewhere leads back to signing in', async ({ page }) => {
  await signedIn(page);
  const url = page.url();
  await page.goto('about:blank');
  await page.context().addCookies([{ name: 'colophon_session', value: 'no-longer-valid', url }]);
  await page.goto('/settings');
  await expect(page).toHaveURL('/login?ended=1');
  await expect(page.getByText('You were signed out.')).toBeVisible();
});

test('no serious accessibility problems, light or dark', async ({ page }) => {
  for (const path of [
    '/',
    '/login',
    '/login/password',
    '/signup',
    '/sign-in?token=x',
    '/delete-account?token=x',
    '/forgot-password',
    '/reset-password?token=x',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectAccessible(page);
  }
  await signedIn(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expectAccessible(page);
});
