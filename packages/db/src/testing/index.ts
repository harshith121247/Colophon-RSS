/**
 * Test support for anything that needs a real database: a freshly migrated, isolated
 * database per test file, and factories for sample rows. Test-only.
 */
import { createIdGenerator, type Clock, type IdGenerator } from '@colophon/contracts';
import { FakeClock, seededRandom, startTestDatabase } from '@colophon/testing';
import { createHash } from 'node:crypto';
import { createDatabase, type Database, type DatabaseHandle } from '../client';
import { runMigrations } from '../migrate';
import { entries, feeds, subscriptions, users } from '../schema/index';

export interface MigratedTestDatabase {
  url: string;
  handle: DatabaseHandle;
  db: Database;
  stop(): Promise<void>;
}

/** Starts an isolated database (Testcontainers or DATABASE_URL) and applies all migrations. */
export async function startMigratedDatabase(): Promise<MigratedTestDatabase> {
  const testDb = await startTestDatabase();
  await runMigrations(testDb.url);
  const handle = createDatabase(testDb.url, { max: 5 });
  return {
    url: testDb.url,
    handle,
    db: handle.db,
    stop: async () => {
      await handle.close();
      await testDb.stop();
    },
  };
}

export interface TestContext {
  db: Database;
  clock: FakeClock;
  ids: IdGenerator;
}

/** Deterministic clock and ID generator for a test. */
export function createTestContext(db: Database, seed = 1): TestContext {
  const clock = new FakeClock('2026-06-01T12:00:00Z');
  return { db, clock, ids: createIdGenerator(clock, seededRandom(seed)) };
}

let sequence = 0;
const next = () => (sequence += 1);

/**
 * Factories insert rows directly. They exist only to arrange test data, so they do not
 * write user events; production changes go through @colophon/core.
 */
export function factories(ctx: { db: Database; clock: Clock; ids: IdGenerator }) {
  return {
    async user(overrides: Partial<typeof users.$inferInsert> = {}) {
      const [row] = await ctx.db
        .insert(users)
        .values({
          id: ctx.ids.uuidv7(),
          email: `user${String(next())}@example.test`,
          createdAt: ctx.clock.now(),
          updatedAt: ctx.clock.now(),
          ...overrides,
        })
        .returning();
      if (!row) throw new Error('factory: user insert returned nothing');
      return row;
    },

    async feed(overrides: Partial<typeof feeds.$inferInsert> = {}) {
      const [row] = await ctx.db
        .insert(feeds)
        .values({
          url: `https://feed${String(next())}.example.test/rss.xml`,
          title: 'Example feed',
          createdAt: ctx.clock.now(),
          updatedAt: ctx.clock.now(),
          ...overrides,
        })
        .returning();
      if (!row) throw new Error('factory: feed insert returned nothing');
      return row;
    },

    /**
     * Inserts `count` entries for a feed, oldest first, and returns them in id order.
     * `each` can override fields per entry (by its index).
     */
    async entries(
      feedId: number,
      count: number,
      each?: (index: number) => Partial<typeof entries.$inferInsert>,
    ) {
      if (count === 0) return [];
      const values = Array.from({ length: count }, (_, index) => {
        const n = next();
        const key = `entry-${String(n)}`;
        return {
          feedId,
          identityKey: key,
          guid: key,
          url: `https://example.test/posts/${String(n)}`,
          title: `Post ${String(n)}`,
          contentHtml: `<p>Post ${String(n)}</p>`,
          // Already cleaned, as lists only ever show cleaned entries (ADR 0010).
          sanitizerVersion: 1,
          contentHash: createHash('sha256').update(key).digest('hex'),
          publishedAt: ctx.clock.now(),
          ingestedAt: ctx.clock.now(),
          updatedAt: ctx.clock.now(),
          ...each?.(index),
        };
      });
      return ctx.db.insert(entries).values(values).returning();
    },

    /** Raw subscription row (no event). Use core's `subscribe` when testing behavior. */
    async subscription(userId: string, feedId: number) {
      const [row] = await ctx.db
        .insert(subscriptions)
        .values({
          id: ctx.ids.uuidv7(),
          userId,
          feedId,
          createdAt: ctx.clock.now(),
          updatedAt: ctx.clock.now(),
        })
        .returning();
      if (!row) throw new Error('factory: subscription insert returned nothing');
      return row;
    },
  };
}
