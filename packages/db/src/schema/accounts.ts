import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { timestamps, tstz, uuidPk } from './columns';

export const users = pgTable(
  'users',
  {
    id: uuidPk(),
    email: text('email').notNull(),
    /** argon2id hash (Phase 2). Nullable to allow future passwordless sign-in. */
    passwordHash: text('password_hash'),
    emailVerifiedAt: tstz('email_verified_at'),
    displayName: text('display_name'),
    /** IANA zone; used only at the edges (Editions, UI). */
    timezone: text('timezone').notNull().default('UTC'),
    /** Reader preferences (text size, line width, serif/sans), validated in core. */
    preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
    /** May open the admin page. Given only from the server's command line (ADR 0018). */
    isAdmin: boolean('is_admin').notNull().default(false),
    /** Blocked by an admin since then: signed out everywhere and unable to sign in. */
    disabledAt: tstz('disabled_at'),
    /** Personal limits; null means the platform's usual one. */
    maxSubscriptions: integer('max_subscriptions'),
    aiTokensPerMonth: integer('ai_tokens_per_month'),
    ...timestamps,
  },
  (t) => [
    // Emails are unique regardless of letter case.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`),
    check('users_max_subscriptions_check', sql`${t.maxSubscriptions} >= 0`),
    check('users_ai_tokens_check', sql`${t.aiTokensPerMonth} >= 0`),
  ],
);

/**
 * Accounts elsewhere that open an account here (ADR 0019). `subject` is the provider's own
 * number for the person; unlike an email address it never moves to somebody else.
 */
export const userIdentities = pgTable(
  'user_identities',
  {
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.subject] }),
    // One of each kind per reader; also serves the foreign key.
    uniqueIndex('user_identities_user_provider_uq').on(t.userId, t.provider),
    check('user_identities_provider_check', sql`${t.provider} in ('google')`),
  ],
);

/** Browser sessions. `id` is the SHA-256 of the cookie token; the token itself is never stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    lastSeenAt: tstz('last_seen_at'),
    userAgent: text('user_agent'),
    /** Hashed client IP, for "sign out other sessions" without storing raw addresses. */
    ipHash: text('ip_hash'),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    // Expired-session cleanup scans by expiry.
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

/** Personal API tokens for third-party clients; only the hash is stored. */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastUsedAt: tstz('last_used_at'),
    revokedAt: tstz('revoked_at'),
  },
  (t) => [index('api_tokens_user_id_idx').on(t.userId)],
);

/** Single-use links sent by email: confirm, reset, sign in, delete the account; hash only. */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuidPk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
  },
  (t) => [
    index('auth_tokens_user_id_idx').on(t.userId),
    check(
      'auth_tokens_purpose_check',
      sql`${t.purpose} in ('verify_email', 'reset_password', 'sign_in', 'delete_account')`,
    ),
  ],
);
