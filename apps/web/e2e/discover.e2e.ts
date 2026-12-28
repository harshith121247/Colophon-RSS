import { expect, expectAccessible, signedIn, test } from './helpers';
import { addSite, articles, follow, newHost } from './sites';

test('a new reader picks websites by topic, into folders, and one undo takes it all back', async ({
  page,
}) => {
  test.setTimeout(60_000);
  // The server fetches the websites it offers before anyone picks them.
  for (const [title, feedUrl] of [
    ['Dezeen', 'https://www.dezeen.com/feed/'],
    ['xkcd', 'https://xkcd.com/rss.xml'],
  ] as const)
    await addSite(page, newHost(), {
      titles: [title],
      feedUrl,
      articles: articles(2, title).map((a) => ({
        ...a,
        html: `<img src="https://photos.example.test/rocket.jpg" alt="">${a.html}`,
      })),
    });
  await signedIn(page);
  await expect(page.getByRole('heading', { name: 'What do you like to read?' })).toBeVisible();
  const large = page.getByRole('list', { name: 'Popular topics' });
  await expect(large.getByRole('button')).toHaveCount(4);
  // Every large card has a photo, also a topic nothing was fetched for yet.
  await expect(large.locator('img')).toHaveCount(4);
  for (const photo of await large.locator('img').all())
    await expect
      .poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBeGreaterThan(200);
  await expectAccessible(page);

  await large.getByRole('button', { name: 'Design and architecture' }).click();
  await expect(page.getByRole('heading', { name: 'Design and architecture' })).toBeFocused();
  await page.getByRole('checkbox', { name: /Dezeen/ }).check();
  await expectAccessible(page);
  // Back works, and what was ticked stays ticked.
  await page.goBack();
  await expect(page.getByText('1 chosen')).toBeVisible();
  await page.getByRole('searchbox', { name: /Search by topic/ }).fill('comics');
  await page.getByRole('checkbox', { name: /xkcd/ }).check();
  await page.getByRole('button', { name: 'Follow 2 websites' }).click();

  await expect(page.locator('.row')).toHaveCount(4);
  await expect(page.getByRole('list', { name: 'Design and architecture' })).toContainText('Dezeen');
  await expect(page.getByRole('list', { name: 'Comics and fun' })).toContainText('xkcd');

  // Folders close, and stay closed.
  const toggle = page.getByRole('button', { name: 'Show what’s in Comics and fun' });
  await toggle.click();
  await expect(page.getByRole('list', { name: 'Comics and fun' })).not.toContainText('xkcd');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('u');
  await expect(page.getByRole('heading', { name: 'What do you like to read?' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Comics and fun' })).toBeHidden();
});

test('a new folder can be named while following, and new websites say they are coming', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/?add=cars');
  await page.getByRole('button', { name: 'Choose all' }).click();
  await page.getByLabel('Put them in').selectOption('New folder…');
  await page.getByRole('button', { name: /^Follow \d+ websites$/ }).click();
  await expect(page.getByText('Give the new folder a name.')).toBeVisible();
  await page.getByLabel('New folder’s name').fill('Weekend');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Weekend' })).toContainText('Electrek');
  await expect(page.getByRole('heading', { name: 'Your articles are on their way' })).toBeVisible();
  await page.goto('/?add=cars');
  await expect(page.getByRole('checkbox', { name: /Electrek/ })).toBeDisabled();
});

test('any word finds something: our websites, related words, and feeds around the web', async ({
  page,
}) => {
  await signedIn(page);
  const box = page.getByRole('searchbox', { name: /Search by topic/ });
  await box.fill('robotics');
  await expect(page.getByRole('heading', { name: 'Robotics' })).toBeVisible();
  await box.fill('aeroplanes');
  await expect(page.getByRole('heading', { name: 'Aviation' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Simple Flying/ })).toBeVisible();
  await box.fill('cooking');
  await expect(page.getByRole('heading', { name: 'Food' })).toBeVisible();

  // A made-up word, so only this test's pretend Hacker News knows it.
  const word = `kites${Math.random().toString(36).slice(2, 8)}`;
  const feedUrl = `https://hnrss.org/newest?q=${word}`;
  await addSite(page, 'hnrss.org', { titles: [word], feedUrl, articles: articles(2) });
  await box.fill(word);
  await expect(
    page.getByRole('heading', { name: `Follow “${word}” around the web` }),
  ).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: `Follow K${word.slice(1)} on Medium` }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'couldn’t find a feed' })).toBeVisible();
  await page.getByRole('button', { name: `Follow K${word.slice(1)} on Hacker News` }).click();
  await expect(
    page.getByRole('button', { name: `Following K${word.slice(1)} on Hacker News` }),
  ).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Your feeds' }).getByRole('button', { name: word }),
  ).toBeVisible();
});

test('search starts with photo cards that run a ready-made search', async ({ page }) => {
  await signedIn(page);
  const host = newHost();
  await addSite(page, host, { articles: articles(2) });
  await follow(page, host);
  await page.goto('/');
  await expect(page.locator('.row').first()).toBeVisible();
  await page.keyboard.press('/');
  const cards = page.getByRole('list', { name: 'Ready-made searches' });
  await expect(cards.locator('img')).toHaveCount(4);
  await expectAccessible(page);
  await cards.getByRole('button', { name: 'Unread this week' }).click();
  await expect(page.locator('.row')).toHaveCount(2);
  await expect(page.getByRole('searchbox', { name: 'Search your articles' })).toHaveValue(
    'is:unread after:7d',
  );
});

test('a name in no topic still finds the websites writing about it', async ({ page }) => {
  await addSite(page, newHost(), {
    titles: ['Longreads'],
    feedUrl: 'https://longreads.com/feed/',
    articles: articles(1, 'The secret life of quokkas'),
  });
  await signedIn(page);
  await page.getByRole('searchbox', { name: /Search by topic/ }).fill('quokka');
  await expect(page.getByRole('heading', { name: 'Writing about “quokka” lately' })).toBeVisible();
  const site = page.getByRole('checkbox', { name: /Longreads.*secret life of quokkas/ });
  await expectAccessible(page);
  await site.check();
  await page.getByRole('button', { name: 'Follow 1 website' }).click();
  await expect(page.locator('.row')).toHaveCount(1);
});

test('explore shows other websites’ articles, by topic, and following one takes a click', async ({
  page,
}) => {
  await addSite(page, newHost(), {
    titles: ['Modern Farmer'],
    feedUrl: 'https://modernfarmer.com/feed/',
    articles: articles(3, 'Tractor'),
  });
  await signedIn(page);
  const sidebar = page.getByRole('navigation', { name: 'Your feeds' });
  await sidebar.getByRole('button', { name: 'Explore' }).click();
  await expect(page.getByRole('heading', { name: 'Explore', level: 1 })).toBeVisible();
  await page.getByLabel('Topic').selectOption('Agriculture');
  await expect(page).toHaveURL(/view=explore%3Aagriculture/);
  const rows = page.locator('.row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Modern Farmer');
  await expect(sidebar.getByRole('button', { name: 'Explore' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expectAccessible(page);

  // Opening one reads it, and a fresh look leaves it out.
  await rows.first().click();
  await expect(page.getByRole('heading', { name: /^Tractor \d$/ })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Follow Modern Farmer' }).click();
  await expect(sidebar.getByRole('list', { name: 'Agriculture' })).toContainText('Modern Farmer');
  await expect(page.getByRole('button', { name: 'Follow Modern Farmer' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Show new ones' }).click();
  await expect(page.getByRole('heading', { name: 'Nothing new here right now' })).toBeVisible();

  // Undo stops following it, and the unread ones can be explored again.
  await page.keyboard.press('u');
  await expect(sidebar.getByRole('list', { name: 'Agriculture' })).toBeHidden();
  await page.getByRole('button', { name: 'Show new ones' }).click();
  await expect(rows).toHaveCount(2);
});
