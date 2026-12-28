/**
 * Signing in without a password (ADR 0019): with a link sent by email, or with Google. Both
 * also open a new account.
 *
 * Either way proves who owns the address. A password chosen before that proof may be a
 * stranger's, who signed up with somebody else's address and is waiting for them to confirm
 * it, so it is thrown away.
 */
import { userIdentities, users, type Transaction } from '@colophon/db';
import { and, eq } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';
import { deleteUser } from './accounts';
import {
  assertRoomForAccount,
  findUserByEmail,
  issueToken,
  normalizeEmail,
  redeemToken,
} from './auth';

const MINUTE = 60_000;
export const SIGN_IN_TOKEN_TTL_MS = 15 * MINUTE;
export const DELETE_TOKEN_TTL_MS = 60 * MINUTE;

type User = typeof users.$inferSelect;

async function createAccount(
  tx: Transaction,
  ctx: CoreContext,
  input: { email: string; displayName?: string | null; timezone?: string | undefined },
): Promise<User> {
  await assertRoomForAccount(tx, ctx);
  const now = ctx.clock.now();
  const [user] = await tx
    .insert(users)
    .values({
      id: ctx.ids.uuidv7(),
      email: input.email,
      displayName: input.displayName ?? null,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!user) throw new Error('createAccount: insert returned nothing');
  return user;
}

/** The person proved the address is theirs. Nothing changes for an address already confirmed. */
async function confirmOwner(tx: Transaction, ctx: CoreContext, userId: string): Promise<void> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
  if (!user || user.emailVerifiedAt) return;
  const now = ctx.clock.now();
  await tx
    .update(users)
    .set({ emailVerifiedAt: now, passwordHash: null, updatedAt: now })
    .where(eq(users.id, userId));
}

/** Two requests for one new address at the same moment: the slower finds the other's account. */
async function retryOnce<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isUniqueViolation(err)) return work();
    throw err;
  }
}

/**
 * A sign-in link for an address, opening an unconfirmed account if there is none. Null when
 * a new account is needed and Colophon is full; the caller answers the same way in all cases
 * and tells the owner by email.
 */
export async function requestSignInLink(
  ctx: CoreContext,
  input: { email: string; timezone?: string | undefined },
): Promise<{ email: string; token: string } | null> {
  const email = normalizeEmail(input.email);
  return retryOnce(async () => {
    const known = await findUserByEmail(ctx.db, email);
    try {
      return await ctx.db.transaction(async (tx) => {
        const user = known ?? (await createAccount(tx, ctx, { ...input, email }));
        const token = await issueToken(tx, ctx, user.id, 'sign_in', SIGN_IN_TOKEN_TTL_MS);
        return { email: user.email, token };
      });
    } catch (err) {
      if (err instanceof DomainError && err.code === 'forbidden') return null;
      throw err;
    }
  });
}

/** Uses up a sign-in link. Returns the user ID; the caller starts the session. */
export async function redeemSignInLink(ctx: CoreContext, token: string): Promise<string> {
  return ctx.db.transaction(async (tx) => {
    const row = await redeemToken(tx, ctx, token, 'sign_in');
    await confirmOwner(tx, ctx, row.userId);
    return row.userId;
  });
}

export interface GoogleAccount {
  /** Google's own number for the person. */
  subject: string;
  email: string;
  /**
   * Google runs the mailbox, so it knows who owns the address today. For other addresses it
   * only knows who owned it once, which isn't enough to open somebody's account.
   */
  ownsAddress: boolean;
  name?: string | null;
}

/** The account that belongs to a Google account, connected or opened on first use. */
export async function signInWithGoogle(
  ctx: CoreContext,
  google: GoogleAccount,
  timezone?: string,
): Promise<string> {
  return retryOnce(async () => {
    const identity = await ctx.db.query.userIdentities.findFirst({
      where: and(eq(userIdentities.provider, 'google'), eq(userIdentities.subject, google.subject)),
    });
    if (identity) return identity.userId;
    if (!google.ownsAddress) {
      throw new DomainError('invalid', 'Use a sign-in link for this address.');
    }
    const email = normalizeEmail(google.email);
    const known = await findUserByEmail(ctx.db, email);
    return ctx.db.transaction(async (tx) => {
      const displayName = google.name?.trim().slice(0, 100) ?? '';
      const user =
        known ??
        (await createAccount(tx, ctx, {
          email,
          displayName: displayName === '' ? null : displayName,
          timezone,
        }));
      await confirmOwner(tx, ctx, user.id);
      // Another Google account may have had this address before; the address has moved on.
      await tx
        .delete(userIdentities)
        .where(and(eq(userIdentities.userId, user.id), eq(userIdentities.provider, 'google')));
      await tx.insert(userIdentities).values({
        provider: 'google',
        subject: google.subject,
        userId: user.id,
        createdAt: ctx.clock.now(),
      });
      return user.id;
    });
  });
}

/** For readers without a password: a link (valid 1 hour) that leads to deleting the account. */
export async function requestAccountDeletion(ctx: CoreContext, userId: string) {
  const user = await ctx.db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new DomainError('not_found', 'Account not found.');
  const token = await ctx.db.transaction((tx) =>
    issueToken(tx, ctx, user.id, 'delete_account', DELETE_TOKEN_TTL_MS),
  );
  return { email: user.email, token };
}

/** Deletes the account a deletion link was made for. */
export async function deleteAccountByLink(ctx: CoreContext, token: string): Promise<void> {
  const userId = await ctx.db.transaction(
    async (tx) => (await redeemToken(tx, ctx, token, 'delete_account')).userId,
  );
  await deleteUser(ctx, userId);
}
