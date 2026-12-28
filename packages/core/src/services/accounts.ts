import { users } from '@colophon/db';
import { eq } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError, isUniqueViolation } from '../errors';

export interface CreateUserInput {
  email: string;
  /** argon2id hash; hashing happens in the auth layer (Phase 2). */
  passwordHash?: string | null;
  displayName?: string | null;
  timezone?: string;
}

/** Creates an account. Emails are unique regardless of case. */
export async function createUser(ctx: CoreContext, input: CreateUserInput) {
  const email = input.email.trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email))
    throw new DomainError('invalid', 'Enter a valid email address.');
  const now = ctx.clock.now();
  try {
    const [row] = await ctx.db
      .insert(users)
      .values({
        id: ctx.ids.uuidv7(),
        email,
        passwordHash: input.passwordHash ?? null,
        displayName: input.displayName ?? null,
        timezone: input.timezone ?? 'UTC',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error('createUser: insert returned nothing');
    return row;
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DomainError('conflict', 'An account with that email already exists.');
    throw err;
  }
}

/**
 * Deletes an account and everything it owns, immediately (no grace period). Global feeds
 * and entries stay; per-user rows cascade. Returns false if the user did not exist.
 */
export async function deleteUser(ctx: CoreContext, userId: string): Promise<boolean> {
  const deleted = await ctx.db
    .delete(users)
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  return deleted.length > 0;
}
