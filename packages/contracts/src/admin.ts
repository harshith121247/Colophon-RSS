/** The admin page (ADR 0018): the platform's health, its accounts, and feeds in trouble. */
import { z } from 'zod';

const count = z.number();

/** One thing the server checks about itself; also what alert emails are about. */
export const healthCheckSchema = z.object({
  id: z.string(),
  /** Plain words, e.g. "Fetching feeds on time". */
  name: z.string(),
  ok: z.boolean(),
  /** What was measured, e.g. "2 minutes behind". */
  detail: z.string(),
});
export type HealthCheck = z.infer<typeof healthCheckSchema>;

/** Written by the worker every few minutes, read by the API. */
export const healthReportSchema = z.object({
  at: z.coerce.date(),
  checks: z.array(healthCheckSchema),
});
export type HealthReport = z.infer<typeof healthReportSchema>;
export const HEALTH_REPORT_KEY = 'colophon:health';
/** Requests that failed on our side, per hour: `…:<epoch hour>`. */
export const SERVER_ERRORS_KEY = 'colophon:server-errors';

export const adminOverviewSchema = z.object({
  /** Null until the worker has checked once. */
  health: healthReportSchema.nullable(),
  accounts: z.object({ total: count, confirmed: count, activeThisWeek: count, blocked: count }),
  /** Sign-ups stop here; null for no limit. */
  maxAccounts: count.nullable(),
  feeds: z.object({ total: count, active: count, degraded: count, dead: count }),
  articles: count,
  databaseBytes: count,
  /** How long 95 in 100 requests took at most since the API started; null before the first. */
  slowestTypicalMs: count.nullable(),
});
export type AdminOverview = z.infer<typeof adminOverviewSchema>;

export const adminSearchSchema = z.object({ q: z.string().trim().max(200).default('') });

export const adminUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  createdAt: z.date(),
  confirmed: z.boolean(),
  lastSeenAt: z.date().nullable(),
  feeds: count,
  isAdmin: z.boolean(),
  blockedAt: z.date().nullable(),
  maxSubscriptions: count.nullable(),
  aiTokensPerMonth: count.nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

const limit = z.number().int().min(0).max(1_000_000_000).nullable();
export const adminUpdateUserSchema = z
  .strictObject({
    blocked: z.boolean().optional(),
    /** Null for the usual limit. */
    maxSubscriptions: limit.optional(),
    aiTokensPerMonth: limit.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');
export type AdminUpdateUser = z.infer<typeof adminUpdateUserSchema>;

export const adminFeedSchema = z.object({
  id: count,
  title: z.string().nullable(),
  url: z.string(),
  health: z.enum(['active', 'degraded', 'dead']),
  failures: count,
  lastErrorClass: z.string().nullable(),
  lastSuccessAt: z.date().nullable(),
  followers: count,
});
export type AdminFeed = z.infer<typeof adminFeedSchema>;

export const adminUpdateFeedSchema = z.strictObject({
  /** `retry` fetches it again now; `stop` ends fetching it, for everybody. */
  action: z.enum(['retry', 'stop']),
});
