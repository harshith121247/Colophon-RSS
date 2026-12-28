/**
 * Accounts and sessions (ADR 0006).
 *
 * - Email must be verified before signing in.
 * - Sessions and email tokens are random 256-bit secrets stored only as SHA-256 hashes.
 * - Answers never reveal whether an email has an account: unknown emails take the same
 *   password-hashing time, and "forgot password"/"resend" return nothing either way.
 *
 * These are security records, not reading state, so they write no user events.
 */
import { authTokens, sessions, users, type Transaction } from '@colophon/db';
import { preferencesSchema, type Profile, type UpdateProfileRequest } from '@colophon/contracts';
import { and, count, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm';
import { validatePassword } from '../auth/password-policy';
import { generateToken, hashToken } from '../auth/tokens';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { deleteUser } from './accounts';

/** Password hashing, provided by the app (argon2id in production). */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface AuthContext extends CoreContext {
  hasher: PasswordHasher;
  /** Session lifetime; renewed while in use (default 30 days). */
  sessionTtlDays?: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const VERIFY_TOKEN_TTL_MS = 24 * HOUR;
export const RESET_TOKEN_TTL_MS = 1 * HOUR;

const INVALID_LINK = 'This link is invalid or has expired. Please request a new one.';
const BAD_CREDENTIALS = 'Incorrect email or password.';

type TokenPurpose = 'verify_email' | 'reset_password' | 'sign_in' | 'delete_account';

export function normalizeEmail(email: string): string {
  const trimmed = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) || trimmed.length > 254) {
    throw new DomainError('invalid', 'Enter a valid email address.');
  }
  return trimmed;
}

export async function findUserByEmail(db: CoreContext['db'], email: string) {
  return db.query.users.findFirst({
    where: sql`lower(${users.email}) = lower(${email.trim()})`,
  });
}

/** Issues a new single-use token, invalidating earlier unused tokens of the same purpose. */
export async function issueToken(
  tx: Transaction,
  ctx: CoreContext,
  userId: string,
  purpose: TokenPurpose,
  ttlMs: number,
): Promise<string> {
  await tx
    .delete(authTokens)
    .where(
      and(
        eq(authTokens.userId, userId),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
      ),
    );
  const token = generateToken();
  const now = ctx.clock.now();
  await tx.insert(authTokens).values({
    id: ctx.ids.uuidv7(),
    userId,
    purpose,
    tokenHash: hashToken(token),
    createdAt: now,
    expiresAt: new Date(now.getTime() + ttlMs),
  });
  return token;
}

/** Locks and validates a token, marking it used. Throws `invalid` for any bad token. */
export async function redeemToken(
  tx: Transaction,
  ctx: CoreContext,
  token: string,
  purpose: TokenPurpose,
) {
  const [row] = await tx
    .select()
    .from(authTokens)
    .where(eq(authTokens.tokenHash, hashToken(token)))
    .for('update');
  const now = ctx.clock.now();
  if (row?.purpose !== purpose || row.usedAt || row.expiresAt <= now) {
    throw new DomainError('invalid', INVALID_LINK);
  }
  await tx.update(authTokens).set({ usedAt: now }).where(eq(authTokens.id, row.id));
  return row;
}

/** Hashes a throwaway password once per hasher, to spend equal time on unknown emails. */
const dummyHashes = new WeakMap<PasswordHasher, Promise<string>>();
function dummyHash(hasher: PasswordHasher): Promise<string> {
  let hash = dummyHashes.get(hasher);
  if (!hash) {
    hash = hasher.hash(generateToken());
    dummyHashes.set(hasher, hash);
  }
  return hash;
}

export interface SignUpResult {
  user: typeof users.$inferSelect;
  /** Raw verification token for the email link. Never stored or logged. */
  verificationToken: string;
}

/**
 * The server is sized for so many people; beyond that it would be slow for everybody. Checked
 * only when someone signs up, so an account already made is never affected.
 */
export async function assertRoomForAccount(tx: Transaction, ctx: CoreContext) {
  const limit = ctx.limits?.maxAccounts;
  if (limit === undefined) return;
  const [row] = await tx.select({ n: count() }).from(users);
  if ((row?.n ?? 0) >= limit) {
    throw new DomainError(
      'forbidden',
      'Colophon is full at the moment, so we can’t open new accounts. Please try again in a few weeks.',
    );
  }
}

const BLOCKED = 'This account has been blocked. Write to us if you think that is a mistake.';

/** Creates an unverified account and a verification token (valid for 24 hours). */
export async function signUp(
  ctx: AuthContext,
  input: {
    email: string;
    password: string;
    displayName?: string | null | undefined;
    timezone?: string | undefined;
  },
): Promise<SignUpResult> {
  const email = normalizeEmail(input.email);
  validatePassword(input.password, email);
  const passwordHash = await ctx.hasher.hash(input.password);
  try {
    return await ctx.db.transaction(async (tx) => {
      await assertRoomForAccount(tx, ctx);
      const now = ctx.clock.now();
      const [user] = await tx
        .insert(users)
        .values({
          id: ctx.ids.uuidv7(),
          email,
          passwordHash,
          displayName: input.displayName ?? null,
          ...(input.timezone ? { timezone: input.timezone } : {}),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!user) throw new Error('signUp: insert returned nothing');
      const verificationToken = await issueToken(
        tx,
        ctx,
        user.id,
        'verify_email',
        VERIFY_TOKEN_TTL_MS,
      );
      return { user, verificationToken };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new DomainError(
        'conflict',
        'An account with that email already exists. Try signing in.',
      );
    }
    throw err;
  }
}

/** Confirms an email address from its link. Returns the user ID (the caller signs them in). */
export async function verifyEmail(ctx: CoreContext, token: string): Promise<string> {
  return ctx.db.transaction(async (tx) => {
    const row = await redeemToken(tx, ctx, token, 'verify_email');
    await tx
      .update(users)
      .set({
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${ctx.clock.now()})`,
        updatedAt: ctx.clock.now(),
      })
      .where(eq(users.id, row.userId));
    return row.userId;
  });
}

/**
 * A fresh verification token if the email belongs to an unverified account; otherwise null.
 * The caller responds the same way in both cases.
 */
export async function resendVerification(ctx: CoreContext, email: string) {
  const user = await findUserByEmail(ctx.db, email);
  if (!user || user.emailVerifiedAt) return null;
  const token = await ctx.db.transaction((tx) =>
    issueToken(tx, ctx, user.id, 'verify_email', VERIFY_TOKEN_TTL_MS),
  );
  return { user, token };
}

/**
 * Checks credentials. Wrong email and wrong password give the same error after the same
 * amount of work. "Not verified" is revealed only once the password is proven correct.
 */
export async function authenticate(ctx: AuthContext, input: { email: string; password: string }) {
  const user = await findUserByEmail(ctx.db, input.email);
  if (!user?.passwordHash) {
    await ctx.hasher.verify(await dummyHash(ctx.hasher), input.password);
    throw new DomainError('unauthorized', BAD_CREDENTIALS);
  }
  if (!(await ctx.hasher.verify(user.passwordHash, input.password))) {
    throw new DomainError('unauthorized', BAD_CREDENTIALS);
  }
  if (!user.emailVerifiedAt) {
    throw new DomainError(
      'forbidden',
      'Please verify your email address first. Check your inbox, or ask us to resend the link.',
    );
  }
  if (user.disabledAt) throw new DomainError('forbidden', BLOCKED);
  return user;
}

export interface NewSession {
  /** Raw session token for the cookie. Never stored or logged. */
  token: string;
  sessionId: string;
  expiresAt: Date;
}

/** Starts a brand-new session (never reuses one, which prevents session fixation). */
export async function createSession(
  ctx: AuthContext,
  userId: string,
  meta: { userAgent?: string | null; ipHash?: string | null } = {},
): Promise<NewSession> {
  // Every way in ends here, a link from an email included.
  const user = await ctx.db.query.users.findFirst({
    columns: { disabledAt: true },
    where: eq(users.id, userId),
  });
  if (user?.disabledAt) throw new DomainError('forbidden', BLOCKED);
  const token = generateToken();
  const now = ctx.clock.now();
  const expiresAt = new Date(now.getTime() + (ctx.sessionTtlDays ?? 30) * DAY);
  const sessionId = hashToken(token);
  await ctx.db.insert(sessions).values({
    id: sessionId,
    userId,
    createdAt: now,
    expiresAt,
    lastSeenAt: now,
    userAgent: meta.userAgent?.slice(0, 512) ?? null,
    ipHash: meta.ipHash ?? null,
  });
  return { token, sessionId, expiresAt };
}

export interface ActiveSession {
  userId: string;
  sessionId: string;
  expiresAt: Date;
  /** True when the expiry was just extended (the caller refreshes the cookie). */
  renewed: boolean;
}

/**
 * Resolves a session token. Sessions slide: once less than half the lifetime remains, use
 * extends them, so active readers stay signed in and idle sessions expire.
 */
const LAST_SEEN_PRECISION_MS = 60 * 60 * 1000;

export async function authenticateSession(
  ctx: AuthContext,
  token: string,
): Promise<ActiveSession | null> {
  const sessionId = hashToken(token);
  const session = await ctx.db.query.sessions.findFirst({ where: eq(sessions.id, sessionId) });
  const now = ctx.clock.now();
  if (!session) return null;
  if (session.expiresAt <= now) {
    await ctx.db.delete(sessions).where(eq(sessions.id, sessionId));
    return null;
  }
  const ttlMs = (ctx.sessionTtlDays ?? 30) * DAY;
  if (session.expiresAt.getTime() - now.getTime() < ttlMs / 2) {
    const expiresAt = new Date(now.getTime() + ttlMs);
    await ctx.db
      .update(sessions)
      .set({ expiresAt, lastSeenAt: now })
      .where(eq(sessions.id, sessionId));
    return { userId: session.userId, sessionId, expiresAt, renewed: true };
  }
  // "Last seen" feeds the scheduler's reader-activity priority. Hourly precision is
  // plenty, and avoids a database write on every request.
  if (
    !session.lastSeenAt ||
    now.getTime() - session.lastSeenAt.getTime() >= LAST_SEEN_PRECISION_MS
  ) {
    await ctx.db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, sessionId));
  }
  return { userId: session.userId, sessionId, expiresAt: session.expiresAt, renewed: false };
}

export async function endSession(ctx: CoreContext, sessionId: string): Promise<void> {
  await ctx.db.delete(sessions).where(eq(sessions.id, sessionId));
}

/** Signs the user out everywhere. Returns how many sessions ended. */
export async function endAllSessions(ctx: CoreContext, userId: string): Promise<number> {
  const ended = await ctx.db
    .delete(sessions)
    .where(eq(sessions.userId, userId))
    .returning({ id: sessions.id });
  return ended.length;
}

/** Removes expired sessions (called by the clean-up job). */
export async function purgeExpiredSessions(ctx: CoreContext): Promise<number> {
  const purged = await ctx.db
    .delete(sessions)
    .where(lt(sessions.expiresAt, ctx.clock.now()))
    .returning({ id: sessions.id });
  return purged.length;
}

/**
 * A reset token (valid 1 hour) if the email belongs to a verified account; otherwise null.
 * The caller responds the same way in both cases.
 */
export async function requestPasswordReset(ctx: CoreContext, email: string) {
  const user = await findUserByEmail(ctx.db, email);
  if (!user?.emailVerifiedAt) return null;
  const token = await ctx.db.transaction((tx) =>
    issueToken(tx, ctx, user.id, 'reset_password', RESET_TOKEN_TTL_MS),
  );
  return { user, token };
}

/** Sets a new password from a reset link and signs out every session. Returns the user ID. */
export async function resetPassword(
  ctx: AuthContext,
  token: string,
  newPassword: string,
): Promise<string> {
  // Validate against the account's email before the (slow) hash; redeem in the transaction.
  const pending = await ctx.db.query.authTokens.findFirst({
    where: and(
      eq(authTokens.tokenHash, hashToken(token)),
      eq(authTokens.purpose, 'reset_password'),
      isNull(authTokens.usedAt),
      gt(authTokens.expiresAt, ctx.clock.now()),
    ),
  });
  if (!pending) throw new DomainError('invalid', INVALID_LINK);
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, pending.userId) });
  if (!owner) throw new DomainError('invalid', INVALID_LINK);
  validatePassword(newPassword, owner.email);
  const passwordHash = await ctx.hasher.hash(newPassword);

  return ctx.db.transaction(async (tx) => {
    const row = await redeemToken(tx, ctx, token, 'reset_password');
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: ctx.clock.now() })
      .where(eq(users.id, row.userId));
    await tx.delete(sessions).where(eq(sessions.userId, row.userId));
    return row.userId;
  });
}

/** The signed-in user's profile. */
export async function getProfile(db: CoreContext['db'], userId: string): Promise<Profile> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new DomainError('not_found', 'Account not found.');
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    timezone: user.timezone,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt,
    isAdmin: user.isAdmin,
    hasPassword: user.passwordHash !== null,
    preferences: preferencesSchema.parse(user.preferences),
  };
}

/**
 * Changes the name, time zone or preferences; whatever is left out stays as it is. These are
 * settings, not reading state, so like the rest of this file they write no user events.
 */
export async function updateProfile(
  ctx: CoreContext,
  userId: string,
  change: UpdateProfileRequest,
): Promise<Profile> {
  await ctx.db
    .update(users)
    .set({
      ...(change.displayName !== undefined ? { displayName: change.displayName } : {}),
      ...(change.timezone !== undefined ? { timezone: change.timezone } : {}),
      // Merged in the database, so two tabs changing different settings don't undo each other.
      ...(change.preferences
        ? {
            preferences: sql`${users.preferences} || ${JSON.stringify(change.preferences)}::jsonb`,
          }
        : {}),
      updatedAt: ctx.clock.now(),
    })
    .where(eq(users.id, userId));
  return getProfile(ctx.db, userId);
}

/** Replaces the password and signs out every other device; this one stays signed in. */
export async function changePassword(
  ctx: AuthContext,
  input: { userId: string; sessionId: string; currentPassword: string; newPassword: string },
): Promise<void> {
  const user = await ctx.db.query.users.findFirst({ where: eq(users.id, input.userId) });
  if (!user) throw new DomainError('not_found', 'Account not found.');
  if (!user.passwordHash || !(await ctx.hasher.verify(user.passwordHash, input.currentPassword))) {
    throw new DomainError('unauthorized', 'Your current password is incorrect.');
  }
  validatePassword(input.newPassword, user.email);
  const passwordHash = await ctx.hasher.hash(input.newPassword);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: ctx.clock.now() })
      .where(eq(users.id, user.id));
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), ne(sessions.id, input.sessionId)));
    // A reset link asked for earlier (perhaps by someone else) must not work afterwards.
    await tx
      .delete(authTokens)
      .where(
        and(
          eq(authTokens.userId, user.id),
          eq(authTokens.purpose, 'reset_password'),
          isNull(authTokens.usedAt),
        ),
      );
  });
}

/** Deletes the account immediately after confirming the password. */
export async function deleteAccount(
  ctx: AuthContext,
  userId: string,
  password: string,
): Promise<void> {
  const user = await ctx.db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new DomainError('not_found', 'Account not found.');
  if (!user.passwordHash || !(await ctx.hasher.verify(user.passwordHash, password))) {
    throw new DomainError('unauthorized', 'That password is incorrect.');
  }
  await deleteUser(ctx, userId);
}
