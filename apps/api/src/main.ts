// Composition root for the API process.
import { createIdGenerator, systemClock, systemRandom } from '@colophon/contracts';
import { S3Client } from '@aws-sdk/client-s3';
import { createDatabase } from '@colophon/db';
import { buildUserAgent, createFetcher } from '@colophon/fetcher';
import { createLogger, createMetricsRegistry, startTracing } from '@colophon/observability';
import { Redis } from 'ioredis';
import { buildApp } from './app';
import { loadApiConfig } from './config';
import { ensureImageBucket, s3ImageCache } from './images/cache';
import { SmtpMailer } from './mail/mailer';
import { createGoogleSignIn } from './security/google';
import { createArgon2Hasher } from './security/password-hasher';

const config = loadApiConfig();
const tracing = startTracing({
  enabled: config.OTEL_ENABLED,
  serviceName: 'api',
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});
const logger = createLogger({ service: 'api', level: config.LOG_LEVEL });
const registry = createMetricsRegistry('api');
const database = createDatabase(config.DATABASE_URL);
const redis = new Redis(config.REDIS_URL);
const s3 = new S3Client({
  endpoint: config.S3_ENDPOINT,
  region: config.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  },
});
await ensureImageBucket(s3, config.S3_BUCKET);

const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = config;
const google =
  clientId && clientSecret
    ? createGoogleSignIn({
        clientId,
        clientSecret,
        redirectUri: `${new URL(config.APP_ORIGIN).origin}/api/auth/google/callback`,
        fetcher: createFetcher({
          clock: systemClock,
          userAgent: buildUserAgent('1.0', config.FETCHER_CONTACT_URL),
          limits: { totalTimeoutMs: 10_000 },
        }),
        clock: systemClock,
      })
    : undefined;

const app = await buildApp({
  logger,
  registry,
  config,
  auth: {
    db: database.db,
    clock: systemClock,
    ids: createIdGenerator(systemClock, systemRandom),
    hasher: createArgon2Hasher(),
    sessionTtlDays: config.SESSION_TTL_DAYS,
  },
  redis,
  google,
  mailer: new SmtpMailer(config.SMTP_URL, config.MAIL_FROM),
  // Feed lookups when someone adds a feed: same SSRF guard and limits as feed fetching.
  feeds: {
    fetcher: createFetcher({
      clock: systemClock,
      userAgent: buildUserAgent('1.0', config.FETCHER_CONTACT_URL),
      limits: { totalTimeoutMs: 15_000 },
    }),
  },
  images: {
    cache: s3ImageCache(s3, config.S3_BUCKET),
    // Same SSRF guard as feed fetching.
    fetcher: createFetcher({
      clock: systemClock,
      userAgent: buildUserAgent('1.0', config.FETCHER_CONTACT_URL),
      limits: { maxBodyBytes: config.IMAGE_PROXY_MAX_BYTES, totalTimeoutMs: 20_000 },
    }),
  },
});

await app.listen({ host: config.HOST, port: config.PORT });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  await app.close();
  redis.disconnect();
  await database.close();
  await tracing.shutdown();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
