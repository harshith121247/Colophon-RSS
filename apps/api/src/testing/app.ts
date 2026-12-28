// Test harness for API integration tests: a real app on a real database and Redis, with an
// in-memory mailer and a fake clock. Test-only.
import { randomUUID } from 'node:crypto';
import {
  createTestContext,
  startMigratedDatabase,
  type MigratedTestDatabase,
} from '@colophon/db/testing';
import { createLogger, createMetricsRegistry } from '@colophon/observability';
import { startTestRedis, type TestRedis } from '@colophon/testing';
import { Redis } from 'ioredis';
import { buildApp, type AppDeps } from '../app';
import { memoryImageCache } from '../images/cache';
import { loadApiConfig } from '../config';
import { MemoryMailer } from '../mail/mailer';
import { createArgon2Hasher } from '../security/password-hasher';

export const ORIGIN = 'http://localhost:8080';
export const PASSWORD = 'correct horse battery';

export interface Infra {
  db: MigratedTestDatabase;
  redis: TestRedis;
  client: Redis;
  stop(): Promise<void>;
}

export async function startInfra(): Promise<Infra> {
  const [db, redis] = await Promise.all([startMigratedDatabase(), startTestRedis()]);
  const client = new Redis(redis.url);
  return {
    db,
    redis,
    client,
    stop: async () => {
      await client.quit();
      await Promise.all([db.stop(), redis.stop()]);
    },
  };
}

/** Builds a fresh app with isolated rate-limit keys. `env` overrides config (e.g. limits). */
/** Test signing key for the image proxy. */
export const TEST_IMAGE_KEYS = [{ id: 'test', secret: 'test-image-proxy-secret-'.padEnd(40, 'x') }];

export async function makeApp(
  infra: Infra,
  env: Record<string, string> = {},
  options: {
    images?: Partial<AppDeps['images']>;
    feeds?: AppDeps['feeds'];
    google?: AppDeps['google'];
    /** Replaces the fake clock and ids, for tests that drive a real browser. */
    core?: Partial<Pick<AppDeps['auth'], 'clock' | 'ids'>>;
  } = {},
) {
  const config = loadApiConfig({
    DATABASE_URL: infra.db.url,
    REDIS_URL: infra.redis.url,
    SMTP_URL: 'smtp://localhost:1025',
    APP_ORIGIN: ORIGIN,
    LOG_LEVEL: 'silent',
    // Never contacted unless a test passes its own cache: the default one is in memory.
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_BUCKET: 'unused',
    S3_ACCESS_KEY_ID: 'unused',
    S3_SECRET_ACCESS_KEY: 'unused',
    IMAGE_PROXY_KEYS: TEST_IMAGE_KEYS.map((k) => `${k.id}:${k.secret}`).join(','),
    ...env,
  });
  const ctx = createTestContext(infra.db.db, Math.floor(Math.random() * 1e9));
  // Light argon2 settings keep tests fast; production uses the OWASP parameters.
  const context = {
    ...ctx,
    ...options.core,
    hasher: createArgon2Hasher({ memoryCost: 1024, timeCost: 1, parallelism: 1 }),
  };
  const mailer = new MemoryMailer();
  const registry = createMetricsRegistry('api-test');
  const liveChannel = `${infra.redis.prefix}live:${randomUUID()}`;
  const app = await buildApp({
    logger: createLogger({ service: 'api-test', level: 'silent' }),
    registry,
    config,
    auth: context,
    redis: infra.client,
    mailer,
    google: options.google,
    rateLimitPrefix: `${infra.redis.prefix}${randomUUID()}:`,
    liveChannel,
    feeds: options.feeds ?? {
      fetcher: { fetch: () => Promise.reject(new Error('no feed fetcher in this test')) },
    },
    images: {
      cache: memoryImageCache(),
      fetcher: { fetch: () => Promise.reject(new Error('no image fetcher in this test')) },
      keyPrefix: `${infra.redis.prefix}${randomUUID()}:`,
      ...options.images,
    },
  });
  return {
    app,
    context,
    mailer,
    clock: ctx.clock,
    config,
    registry,
    core: ctx,
    liveChannel,
    redis: infra.client,
  };
}

export type TestApp = Awaited<ReturnType<typeof makeApp>>;

let n = 0;
export const uniqueEmail = () =>
  `reader${String((n += 1))}.${randomUUID().slice(0, 8)}@example.test`;

/** The token from the newest email sent to `to`. */
export function tokenFromEmail(t: TestApp, to: string): string {
  const mail = t.mailer.lastTo(to);
  const match = mail ? /token=([A-Za-z0-9_-]+)/.exec(mail.text) : null;
  if (!match?.[1]) throw new Error(`no token in email to ${to}`);
  return match[1];
}

export function sessionCookie(res: { cookies: { name: string; value: string }[] }) {
  return res.cookies.find((c) => c.name === 'colophon_session');
}

/** Signs up and verifies a user; returns their email and session cookie header. */
export async function verifiedUser(t: TestApp, email = uniqueEmail()) {
  await t.app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: PASSWORD },
  });
  const res = await t.app.inject({
    method: 'GET',
    url: `/api/auth/verify?token=${tokenFromEmail(t, email)}`,
  });
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error('verification did not set a session cookie');
  return { email, cookie: `colophon_session=${cookie.value}` };
}
