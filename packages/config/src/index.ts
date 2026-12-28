/**
 * @colophon/config — typed environment configuration.
 *
 * Each app composes the fragments it needs into one Zod object and calls {@link loadConfig}
 * once at startup. Invalid or missing variables fail fast with a readable list of problems.
 * Error messages name the variables but never echo their values, so secrets cannot leak
 * into logs.
 */
import { z } from 'zod';

/** Thrown when environment variables fail validation. */
export class ConfigError extends Error {
  readonly code = 'config_invalid';

  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export type Env = Readonly<Record<string, string | undefined>>;

/**
 * Validates `env` against `schema` and returns the typed result.
 *
 * @throws {ConfigError} listing every invalid or missing variable (values are never included).
 */
export function loadConfig<S extends z.ZodType>(schema: S, env: Env = process.env): z.output<S> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const key = issue.path.map(String).join('.') || '(root)';
    return `${key}: ${issue.message}`;
  });
  throw new ConfigError(problems);
}

const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

/** Settings every process needs. */
export const baseEnv = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: logLevel.default('info'),
});

/** HTTP listener settings for services that accept requests. */
export const httpEnv = (defaultPort: number) =>
  z.object({
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(defaultPort),
  });

/** Port for the internal health/metrics server of background processes. */
export const opsEnv = (defaultPort: number) =>
  z.object({
    OPS_PORT: z.coerce.number().int().min(1).max(65535).default(defaultPort),
  });

export const databaseEnv = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' }),
});

export const redisEnv = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'must be a redis:// or rediss:// URL' }),
});

/** S3-compatible object storage (SeaweedFS locally, any S3 provider in production). */
export const objectStorageEnv = z.object({
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
});

/** Web origin and cookie behaviour for authentication. */
export const authEnv = z.object({
  /** Public origin of the app, e.g. https://colophon.app. Used for links and CSRF checks. */
  APP_ORIGIN: z.url().default('http://localhost:8080'),
  /** Send cookies only over HTTPS. Defaults to on; set false for plain-http local dev. */
  COOKIE_SECURE: z.stringbool().default(true),
  /** Trust X-Forwarded-* from the reverse proxy (true behind Caddy). */
  TRUST_PROXY: z.stringbool().default(false),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
});

/** Outgoing email. In development SMTP points at Mailpit. */
export const mailEnv = z.object({
  SMTP_URL: z.url({ protocol: /^smtps?$/, error: 'must be an smtp:// or smtps:// URL' }),
  MAIL_FROM: z.string().min(3).default('Colophon <no-reply@colophon.test>'),
});

const optionalSecret = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

/** "Continue with Google" (ADR 0019). Without both, the button isn't offered. */
export const googleEnv = z.object({
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,
});

/**
 * Abuse limits (CLAUDE.md §5). Each is "N requests per window"; all are tunable here and
 * nowhere else.
 */
export const limitsEnv = z.object({
  LIMIT_SIGNUP_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(5),
  /** Sign-in links asked for from one connection; each one is an email. */
  LIMIT_LINK_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(20),
  LIMIT_LOGIN_PER_IP_PER_15MIN: z.coerce.number().int().min(1).default(20),
  LIMIT_LOGIN_PER_EMAIL_PER_15MIN: z.coerce.number().int().min(1).default(10),
  LIMIT_EMAIL_PER_ADDRESS_PER_HOUR: z.coerce.number().int().min(1).default(3),
  LIMIT_API_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  /** Image proxy requests per IP; one article page can show dozens of images. */
  LIMIT_IMAGES_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(600),
  /** Feed lookups (each fetches the address) per user; adding feeds is occasional. */
  LIMIT_DISCOVER_PER_USER_PER_HOUR: z.coerce.number().int().min(1).default(60),
  /** Emails sent in a day, all together. A free Gmail account stops at 500. */
  LIMIT_EMAILS_PER_DAY: z.coerce.number().int().min(1).default(450),
  /** Accounts this server takes on; sign-ups stop there. Unset for no limit. */
  MAX_ACCOUNTS: z.coerce.number().int().min(1).optional(),
  QUOTA_MAX_SUBSCRIPTIONS: z.coerce.number().int().min(1).default(500),
  /** Saved searches in the sidebar, per user (Phase 7). */
  QUOTA_MAX_SMART_FOLDERS: z.coerce.number().int().min(1).default(50),
  // Enforced by the features that use them: OPML import (Phase 6) and AI (Phase 11).
  QUOTA_MAX_OPML_ENTRIES: z.coerce.number().int().min(1).default(1000),
  QUOTA_MAX_OPML_BYTES: z.coerce.number().int().min(1024).default(1_048_576),
  QUOTA_AI_TOKENS_PER_MONTH: z.coerce.number().int().min(0).default(100_000),
});

const IMAGE_KEY = /^([a-z0-9]{1,16}):(.{32,})$/;

/**
 * Signing keys for the image proxy, as `id:secret[,id:secret…]`. The first key signs; every
 * listed key verifies, so a key can be rotated by putting the new one first and removing the
 * old one once articles have been re-signed (ADR 0010).
 */
export const imageProxyEnv = z.object({
  IMAGE_PROXY_KEYS: z.string().transform((value, ctx) => {
    const keys = value.split(',').map((part) => IMAGE_KEY.exec(part.trim()));
    if (keys.length === 0 || keys.some((k) => !k)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be id:secret pairs (id 1–16 lowercase letters/digits, secret 32+ chars)',
      });
      return z.NEVER;
    }
    return keys.map((k) => ({ id: k?.[1] ?? '', secret: k?.[2] ?? '' }));
  }),
  /** Largest image the proxy will pass on. */
  IMAGE_PROXY_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(10 * 1024 * 1024),
  /** Days a proxied image stays cached before it is fetched again. */
  IMAGE_CACHE_DAYS: z.coerce.number().int().min(1).default(30),
});

/** OpenTelemetry tracing; off unless explicitly enabled. */
export const telemetryEnv = z.object({
  OTEL_ENABLED: z.stringbool().default(false),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
});
