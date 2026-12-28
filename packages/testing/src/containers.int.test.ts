import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIntegration, startTestDatabase, startTestRedis } from './containers';
import type { TestDatabase, TestRedis } from './containers';

describeIntegration('Postgres test database', () => {
  let db: TestDatabase | undefined;
  let client: pg.Client | undefined;

  beforeAll(async () => {
    db = await startTestDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
  }, 120_000);

  afterAll(async () => {
    // Optional chaining: if setup failed, report that error instead of a cleanup crash.
    await client?.end();
    await db?.stop();
  });

  it('connects and runs a query', async () => {
    const { rows } = await client!.query<{ ok: number }>('SELECT 1 AS ok');
    expect(rows[0]?.ok).toBe(1);
  });

  it('can enable the search extensions the app relies on', async () => {
    await client!.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await client!.query('CREATE EXTENSION IF NOT EXISTS unaccent');
    const { rows } = await client!.query<{ s: string }>(`SELECT unaccent('Crème brûlée') AS s`);
    expect(rows[0]?.s).toBe('Creme brulee');
  });

  it('has pgvector available (required in CI and Docker)', async () => {
    const { rows } = await client!.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_available_extensions WHERE name = 'vector'`,
    );
    const available = rows[0]?.n === '1';
    // Local non-Docker Postgres may lack pgvector; CI always uses the pgvector image.
    if (process.env.CI) expect(available).toBe(true);
    if (available) await client!.query('CREATE EXTENSION IF NOT EXISTS vector');
  });
});

describeIntegration('Redis test instance', () => {
  let redis: TestRedis | undefined;
  let client: Redis | undefined;

  beforeAll(async () => {
    redis = await startTestRedis();
    client = new Redis(redis.url, { lazyConnect: true });
    await client.connect();
  }, 120_000);

  afterAll(async () => {
    await client?.quit();
    await redis?.stop();
  });

  it('responds to PING', async () => {
    expect(await client!.ping()).toBe('PONG');
  });

  it('isolates keys with a unique prefix', async () => {
    const key = `${redis!.prefix}hello`;
    await client!.set(key, 'world', 'EX', 60);
    expect(await client!.get(key)).toBe('world');
  });
});
