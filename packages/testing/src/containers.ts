import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { GenericContainer, Wait } from 'testcontainers';
import pg from 'pg';
import { describe, vi } from 'vitest';

/** Image versions must match infra/docker/compose*.yml. */
export const POSTGRES_IMAGE = 'pgvector/pgvector:1.0.0-pg18';
export const REDIS_IMAGE = 'redis:8.12.2-alpine';

/** Raised when an integration test has neither Docker nor an explicit service URL. */
export class IntegrationUnavailableError extends Error {
  readonly code = 'integration_unavailable';
}

const HOW_TO_FIX =
  'Start Docker (Testcontainers is used automatically), or set DATABASE_URL / REDIS_URL to ' +
  'running services. To run unit tests only, set SKIP_INTEGRATION=1 (e.g. `pnpm test:unit`).';

/**
 * Time allowed for each setup/teardown hook in an integration suite. Real services shut down
 * gracefully (a BullMQ worker waits out its blocking Redis read), which can exceed Vitest's
 * 10 s default on a busy CI runner. Tests themselves keep the default.
 */
export const INTEGRATION_HOOK_TIMEOUT_MS = 60_000;

/**
 * `describe` for integration suites. Skipped only when SKIP_INTEGRATION=1 is set explicitly,
 * never silently: without Docker or service URLs the suite fails with instructions.
 */
export function describeIntegration(name: string, body: () => void): void {
  const suite = process.env.SKIP_INTEGRATION === '1' ? describe.skip : describe;
  suite(name, () => {
    // Applies to hooks registered below; an explicit per-hook timeout still wins.
    vi.setConfig({ hookTimeout: INTEGRATION_HOOK_TIMEOUT_MS });
    body();
  });
}

export interface TestDatabase {
  /** Connection string for a fresh, empty database owned by this test run. */
  url: string;
  stop(): Promise<void>;
}

/**
 * Provides an isolated Postgres database. If DATABASE_URL is set it is used as an admin
 * connection to create a uniquely named database (parallel-safe); otherwise a Testcontainers
 * Postgres (with pgvector) is started.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env.DATABASE_URL;
  if (adminUrl) return createIsolatedDatabase(adminUrl);

  let container;
  try {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  } catch (err) {
    throw new IntegrationUnavailableError(`Could not start Postgres container. ${HOW_TO_FIX}`, {
      cause: err,
    });
  }
  const started = container;
  return {
    url: started.getConnectionUri(),
    stop: async () => {
      await started.stop();
    },
  };
}

async function createIsolatedDatabase(adminUrl: string): Promise<TestDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    // Identifier is generated above (hex only), so it is safe to interpolate.
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    stop: async () => {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
}

export interface TestRedis {
  url: string;
  /** Key prefix unique to this test run; use it for every key and queue name. */
  prefix: string;
  stop(): Promise<void>;
}

/**
 * Provides a Redis connection. Uses REDIS_URL when set (isolation via a unique key prefix),
 * otherwise starts a Testcontainers Redis.
 */
export async function startTestRedis(): Promise<TestRedis> {
  const prefix = `test:${randomUUID()}:`;
  const envUrl = process.env.REDIS_URL;
  if (envUrl) return { url: envUrl, prefix, stop: () => Promise.resolve() };

  let container;
  try {
    container = await new RedisContainer(REDIS_IMAGE).start();
  } catch (err) {
    throw new IntegrationUnavailableError(`Could not start Redis container. ${HOW_TO_FIX}`, {
      cause: err,
    });
  }
  const started = container;
  return {
    url: started.getConnectionUrl(),
    prefix,
    stop: async () => {
      await started.stop();
    },
  };
}

/** Image version must match infra/docker/compose*.yml. */
export const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.58';

/** Same local-only placeholder credentials as infra/docker/seaweedfs-s3.json. */
const TEST_S3_ACCESS_KEY = 'dev-access-key';
const TEST_S3_SECRET_KEY = 'dev-secret-key';

export interface TestObjectStorage {
  endpoint: string;
  region: string;
  /** Unique per call, so tests never see each other's objects. */
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  stop(): Promise<void>;
}

/**
 * S3-compatible storage for integration tests: `S3_TEST_ENDPOINT` if set (a running
 * SeaweedFS with the dev credentials), otherwise a SeaweedFS container. Deliberately not
 * `S3_ENDPOINT`, so tests can never write into a configured real bucket.
 */
export async function startTestObjectStorage(): Promise<TestObjectStorage> {
  const bucket = `test-${randomUUID().slice(0, 18)}`;
  const base = {
    region: 'us-east-1',
    bucket,
    accessKeyId: TEST_S3_ACCESS_KEY,
    secretAccessKey: TEST_S3_SECRET_KEY,
  };
  const envEndpoint = process.env.S3_TEST_ENDPOINT;
  if (envEndpoint) return { ...base, endpoint: envEndpoint, stop: () => Promise.resolve() };

  const config = JSON.stringify({
    identities: [
      {
        name: 'test',
        credentials: [{ accessKey: TEST_S3_ACCESS_KEY, secretKey: TEST_S3_SECRET_KEY }],
        actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
      },
    ],
  });
  let container;
  try {
    container = await new GenericContainer(SEAWEEDFS_IMAGE)
      .withCommand(['server', '-dir=/data', '-s3', '-s3.port=8333', '-s3.config=/etc/s3.json'])
      .withCopyContentToContainer([{ content: config, target: '/etc/s3.json' }])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forListeningPorts())
      .withStartupTimeout(120_000)
      .start();
  } catch (err) {
    throw new IntegrationUnavailableError(
      `Could not start SeaweedFS container. Start Docker, or set S3_TEST_ENDPOINT. ${HOW_TO_FIX}`,
      { cause: err },
    );
  }
  const started = container;
  return {
    ...base,
    endpoint: `http://${started.getHost()}:${String(started.getMappedPort(8333))}`,
    stop: async () => {
      await started.stop();
    },
  };
}
