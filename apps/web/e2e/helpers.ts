import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery';
export const newEmail = () => `reader.${randomUUID().slice(0, 12)}@example.test`;

/** Every test also fails on a script error or anything the page's security policy blocks. */
export const test = base.extend<{ quiet: undefined }>({
  quiet: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      page.on('console', (message) => {
        // Refused requests (a wrong password) are part of what is being tested.
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
          problems.push(message.text());
      });
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** The secret from the newest email sent to an address. */
export async function tokenFor(page: Page, email: string): Promise<string> {
  const response = await page.request.get(`/__test/token?email=${encodeURIComponent(email)}`);
  expect(response.ok()).toBe(true);
  return response.text();
}

/** A new, confirmed, signed-in reader, made through the API. */
export async function signedIn(page: Page, email = newEmail()): Promise<string> {
  const res = await page.request.post('/api/auth/signup', { data: { email, password: PASSWORD } });
  expect(res.status()).toBe(201);
  await page.goto(`/api/auth/verify?token=${await tokenFor(page, email)}`);
  await expect(page.getByRole('navigation', { name: 'Your feeds' })).toBeVisible();
  return email;
}

/** No serious accessibility problems, in the light and the dark theme. */
export async function expectAccessible(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    // The device alone doesn't make it dark; that is the reader's choice.
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, colorScheme);
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(
      serious.map((v) => `${colorScheme}: ${v.id} ${v.nodes.map((n) => n.html).join(' ')}`),
    ).toEqual([]);
  }
}
