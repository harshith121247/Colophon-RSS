import './types';
import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { AuthContext } from '@colophon/core';
import { createImageSigner } from '@colophon/content';
import { SERVER_ERRORS_KEY } from '@colophon/contracts';
import type { Fetcher } from '@colophon/fetcher';
import { Counter, Histogram, type Logger, type Registry } from '@colophon/observability';
import { createRateLimiter } from '@colophon/rate-limit';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiConfig } from './config';
import { useErrorHandler, useZod } from './http';
import type { Mailer } from './mail/mailer';
import type { ImageCache } from './images/cache';
import { registerImageRoutes } from './images/route';
import { createFeedResolver, type Resolver } from './feeds/resolve';
import { readHealth, registerAdminRoutes } from './routes/admin';
import { registerAuthRoutes } from './routes/auth';
import { createLiveHub } from './live/hub';
import { registerLibraryRoutes } from './routes/library';
import { registerLiveRoutes } from './routes/live';
import { registerOpmlRoutes } from './routes/opml';
import { registerReaderRoutes } from './routes/reader';
import { registerSearchRoutes } from './routes/search';
import { registerMeRoutes } from './routes/me';
import { rateRules } from './rules';
import { allowAllBotCheck, type BotCheck } from './security/bot-check';
import type { GoogleSignIn } from './security/google';
import { registerSecurityHooks } from './security/hooks';

/** Seconds; the admin page shows the one 95 in 100 requests stay under. */
const DURATION_BUCKETS = [0.025, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2, 5];
/** The worker reports every 5 minutes; silence this long means it has stopped. */
const HEALTH_REPORT_MAX_AGE_MS = 20 * 60_000;

export interface AppDeps {
  logger: Logger;
  registry: Registry;
  config: ApiConfig;
  /** Database, clock, IDs, and password hasher for core services. */
  auth: AuthContext;
  redis: Redis;
  mailer: Mailer;
  botCheck?: BotCheck;
  /** "Continue with Google"; without it the route says it isn't offered. */
  google?: GoogleSignIn | undefined;
  /** The image proxy's cache and fetcher (main.ts builds them; tests pass fakes). */
  images: { cache: ImageCache; fetcher: Fetcher; keyPrefix?: string };
  /** Fetches addresses people want to follow (main.ts builds it; tests pass a fake). */
  feeds: { fetcher: Fetcher } | { resolver: Resolver };
  /** Prefix for rate-limit keys in Redis (tests use a unique one). */
  rateLimitPrefix?: string;
  /** Redis channel for live updates (tests use a unique one). */
  liveChannel?: string;
}

/**
 * Builds the Fastify app without starting it, so tests can drive it with `inject()`.
 *
 * Public routes live under `/api/*` (the reverse proxy forwards only that prefix).
 * `/metrics` sits outside `/api` on purpose: reachable inside the Docker network for
 * Prometheus, never through the public proxy.
 */
export async function buildApp(deps: AppDeps) {
  const app = Fastify({
    // pino's Logger satisfies FastifyBaseLogger, but passing it as-is gives the app a
    // logger-specific type that the shared helpers (typed on FastifyInstance) reject.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- see above
    loggerInstance: deps.logger as FastifyBaseLogger,
    trustProxy: deps.config.TRUST_PROXY,
    bodyLimit: 64 * 1024,
    // Our own IDs only: a client-supplied ID could be used to forge or confuse log trails.
    genReqId: () => randomUUID(),
    requestIdHeader: false,
  });
  // Quotas come from config, so every core service called by a route enforces them.
  const auth: AuthContext = {
    ...deps.auth,
    limits: {
      maxSubscriptions: deps.config.QUOTA_MAX_SUBSCRIPTIONS,
      maxSmartFolders: deps.config.QUOTA_MAX_SMART_FOLDERS,
      ...(deps.config.MAX_ACCOUNTS === undefined ? {} : { maxAccounts: deps.config.MAX_ACCOUNTS }),
    },
  };

  const rateLimitDecisions = new Counter({
    name: 'colophon_rate_limit_decisions_total',
    help: 'Rate-limit checks by rule and outcome (allowed or blocked)',
    labelNames: ['rule', 'outcome'] as const,
    registers: [deps.registry],
  });
  const quotaRejections = new Counter({
    name: 'colophon_quota_rejections_total',
    help: 'Requests refused because a per-user quota was reached',
    labelNames: ['quota'] as const,
    registers: [deps.registry],
  });
  const limiter = createRateLimiter({
    redis: deps.redis,
    clock: auth.clock,
    ...(deps.rateLimitPrefix ? { prefix: deps.rateLimitPrefix } : {}),
    onDecision: (rule, allowed) => {
      rateLimitDecisions.inc({ rule, outcome: allowed ? 'allowed' : 'blocked' });
    },
  });
  const rules = rateRules(deps.config);

  useZod(app);
  useErrorHandler(app, {
    quotaExceeded: (quota) => {
      quotaRejections.inc({ quota });
    },
  });
  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id);
    done();
  });
  // API responses are data, never pages: nothing in them may run or be framed. Routes that
  // set their own policy (the image proxy's sandbox) keep it.
  app.addHook('onSend', (_request, reply, payload, done) => {
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    }
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    done(null, payload);
  });
  await app.register(cookie);
  registerSecurityHooks(app, { auth, config: deps.config, limiter, rules });

  const requests = new Counter({
    name: 'http_requests_total',
    help: 'HTTP requests handled by the API',
    labelNames: ['method', 'route', 'status'] as const,
    registers: [deps.registry],
  });
  const duration = new Histogram({
    name: 'colophon_http_request_duration_seconds',
    help: 'Time to answer an API request (live streams and pictures left out)',
    buckets: DURATION_BUCKETS,
    registers: [deps.registry],
  });
  app.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions.url ?? '';
    if (!route.startsWith('/api/img') && !route.startsWith('/api/events'))
      duration.observe(reply.elapsedTime / 1000);
    if (reply.statusCode >= 500) {
      const key = `${SERVER_ERRORS_KEY}:${String(Math.floor(auth.clock.nowMs() / 3_600_000))}`;
      deps.redis
        .multi()
        .incr(key)
        .expire(key, 7200)
        .exec()
        .catch(() => undefined); // The error itself is in the log either way.
    }
    requests.inc({
      method: request.method,
      route: request.routeOptions.url ?? 'unmatched',
      status: String(reply.statusCode),
    });
    done();
  });

  app.get('/api/health', { config: { auth: 'public', skipApiRateLimit: true } }, () => ({
    status: 'ok',
    service: 'api',
  }));

  // For an outside watcher, which also notices when the whole server is gone. It says only
  // whether anything is wrong, never what.
  app.get('/api/status', { config: { auth: 'public' } }, async (_request, reply) => {
    const report = await readHealth(deps.redis).catch(() => null);
    const well =
      report !== null &&
      auth.clock.nowMs() - report.at.getTime() < HEALTH_REPORT_MAX_AGE_MS &&
      report.checks.every((c) => c.ok);
    return reply.code(well ? 200 : 503).send({ status: well ? 'ok' : 'trouble' });
  });

  app.get('/metrics', async (_request, reply) => {
    const body = await deps.registry.metrics();
    return reply.type(deps.registry.contentType).send(body);
  });

  registerAuthRoutes(app, {
    auth,
    config: deps.config,
    limiter,
    rules,
    mailer: deps.mailer,
    botCheck: deps.botCheck ?? allowAllBotCheck,
    google: deps.google,
  });
  registerAdminRoutes(app, {
    core: auth,
    config: deps.config,
    redis: deps.redis,
    slowestTypicalMs: async () => {
      const { values } = await duration.get();
      const total = values.find((v) => v.metricName?.endsWith('_count'))?.value ?? 0;
      if (total === 0) return null;
      const within = DURATION_BUCKETS.find(
        (b) =>
          (values.find((v) => (v.labels as { le?: number | string }).le === b)?.value ?? 0) >=
          total * 0.95,
      );
      return (within ?? 10) * 1000;
    },
  });
  registerMeRoutes(app, { auth, config: deps.config, limiter, rules });
  const hub = await createLiveHub({
    redis: deps.redis,
    db: auth.db,
    logger: deps.logger,
    maxConnectionsPerUser: deps.config.LIVE_MAX_CONNECTIONS_PER_USER,
    ...(deps.liveChannel ? { channel: deps.liveChannel } : {}),
  });
  app.addHook('onClose', async () => {
    await hub.close();
  });
  registerLiveRoutes(app, { hub });
  const signImage = createImageSigner(deps.config.IMAGE_PROXY_KEYS);
  registerLibraryRoutes(app, {
    core: auth,
    signImage,
    resolver:
      'resolver' in deps.feeds
        ? deps.feeds.resolver
        : createFeedResolver({ fetcher: deps.feeds.fetcher, clock: auth.clock }),
    limiter,
    rules,
  });
  registerReaderRoutes(app, { core: auth, signImage });
  registerSearchRoutes(app, { core: auth });
  registerOpmlRoutes(app, { core: auth, config: deps.config });
  registerImageRoutes(app, {
    keys: deps.config.IMAGE_PROXY_KEYS,
    cache: deps.images.cache,
    fetcher: deps.images.fetcher,
    redis: deps.redis,
    limiter,
    rules,
    clock: auth.clock,
    maxBytes: deps.config.IMAGE_PROXY_MAX_BYTES,
    cacheDays: deps.config.IMAGE_CACHE_DAYS,
    ...(deps.images.keyPrefix ? { keyPrefix: deps.images.keyPrefix } : {}),
    metrics: new Counter({
      name: 'colophon_image_proxy_requests_total',
      help: 'Image proxy requests by result (cached, fetched, bad_signature, refused_type, upstream_error)',
      labelNames: ['result'] as const,
      registers: [deps.registry],
    }),
  });

  return app;
}
