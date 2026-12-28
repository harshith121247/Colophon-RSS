// `pnpm db:seed` — loads sample data for local development. Idempotent: safe to re-run.
// Sample feeds point at the local fixture server (`pnpm fixtures:serve`), never the internet.
import { createHash } from 'node:crypto';
import { createIdGenerator, systemClock, systemRandom } from '@colophon/contracts';
import { createDatabase } from '../src/client';
import { entries, feeds, folders, subscriptions, users } from '../src/schema/index';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env or export it.');
  process.exit(1);
}

const DEMO_EMAIL = 'demo@colophon.test';
const FIXTURE = process.env.FIXTURE_BASE_URL ?? 'http://localhost:4010';
const ids = createIdGenerator(systemClock, systemRandom);
const now = systemClock.now();
const { db, close } = createDatabase(url, { max: 1 });

try {
  await db.transaction(async (tx) => {
    const existing = await tx.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, DEMO_EMAIL),
    });
    if (existing) {
      console.log(`Seed data already present (${DEMO_EMAIL}); nothing to do.`);
      return;
    }

    const userId = ids.uuidv7();
    await tx.insert(users).values({
      id: userId,
      email: DEMO_EMAIL,
      displayName: 'Demo Reader',
      emailVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const folderId = ids.uuidv7();
    await tx
      .insert(folders)
      .values({ id: folderId, userId, name: 'Reading', createdAt: now, updatedAt: now });

    const feedRows = await tx
      .insert(feeds)
      .values([
        {
          url: `${FIXTURE}/feeds/basic.xml`,
          title: 'Fixture Feed',
          siteUrl: 'https://fixture.example/',
          createdAt: now,
          updatedAt: now,
        },
        {
          url: `${FIXTURE}/feeds/basic.xml?variant=second`,
          title: 'Second Fixture Feed',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .onConflictDoNothing()
      .returning();

    for (const [i, feed] of feedRows.entries()) {
      const posts = Array.from({ length: 5 }, (_, n) => {
        const key = `seed-${String(feed.id)}-${String(n + 1)}`;
        return {
          feedId: feed.id,
          identityKey: key,
          guid: key,
          url: `https://fixture.example/posts/${String(feed.id)}/${String(n + 1)}`,
          title: `${feed.title ?? 'Feed'}: post ${String(n + 1)}`,
          contentHtml: `<p>Sample post ${String(n + 1)} from ${feed.title ?? 'a feed'}.</p>`,
          contentHash: createHash('sha256').update(key).digest('hex'),
          publishedAt: now,
          ingestedAt: now,
          updatedAt: now,
        };
      });
      await tx.insert(entries).values(posts);
      await tx.insert(subscriptions).values({
        id: ids.uuidv7(),
        userId,
        feedId: feed.id,
        folderId: i === 0 ? folderId : null,
        createdAt: now,
        updatedAt: now,
      });
    }
    console.log(`Seeded ${DEMO_EMAIL} with ${String(feedRows.length)} feeds and 10 entries.`);
  });
} finally {
  await close();
}
