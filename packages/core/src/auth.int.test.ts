import { sessions } from '@colophon/db';
import {
  createTestContext,
  startMigratedDatabase,
  type MigratedTestDatabase,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  authenticate,
  authenticateSession,
  createSession,
  deleteAccount,
  endAllSessions,
  endSession,
  getProfile,
  purgeExpiredSessions,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  signUp,
  verifyEmail,
  type AuthContext,
  type PasswordHasher,
} from './index';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PASSWORD = 'correct horse battery';

/** Fast stand-in for argon2 that counts verify calls (to check timing equalization). */
function testHasher(): PasswordHasher & { verifyCalls: number } {
  const digest = (pw: string) => `test$${createHash('sha256').update(pw).digest('hex')}`;
  const hasher = {
    verifyCalls: 0,
    hash: (pw: string) => Promise.resolve(digest(pw)),
    verify: (hash: string, pw: string) => {
      hasher.verifyCalls += 1;
      return Promise.resolve(hash === digest(pw));
    },
  };
  return hasher;
}

describeIntegration('accounts and sessions', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: AuthContext & ReturnType<typeof createTestContext>;
  let hasher: ReturnType<typeof testHasher>;
  let n = 0;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(() => {
    hasher = testHasher();
    ctx = { ...createTestContext(t!.db, Math.floor(Math.random() * 1e9)), hasher };
  });

  const email = () => `reader${String((n += 1))}@example.test`;

  async function verifiedUser() {
    const address = email();
    const { user, verificationToken } = await signUp(ctx, { email: address, password: PASSWORD });
    await verifyEmail(ctx, verificationToken);
    return { user, email: address };
  }

  const expectCode = (code: string) => expect.objectContaining({ code }) as unknown;

  describe('sign-up and verification', () => {
    it('creates an unverified account with a hashed password', async () => {
      const { user, verificationToken } = await signUp(ctx, { email: email(), password: PASSWORD });
      expect(user.emailVerifiedAt).toBeNull();
      expect(user.passwordHash).not.toContain(PASSWORD);
      expect(verificationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('refuses weak passwords and duplicate emails', async () => {
      await expect(signUp(ctx, { email: email(), password: 'short' })).rejects.toEqual(
        expectCode('invalid'),
      );
      const address = email();
      await signUp(ctx, { email: address, password: PASSWORD });
      await expect(
        signUp(ctx, { email: address.toUpperCase(), password: PASSWORD }),
      ).rejects.toEqual(expectCode('conflict'));
    });

    it('blocks sign-in until the email is verified, then allows it', async () => {
      const address = email();
      const { verificationToken } = await signUp(ctx, { email: address, password: PASSWORD });
      await expect(authenticate(ctx, { email: address, password: PASSWORD })).rejects.toEqual(
        expectCode('forbidden'),
      );
      await verifyEmail(ctx, verificationToken);
      await expect(
        authenticate(ctx, { email: address, password: PASSWORD }),
      ).resolves.toMatchObject({
        email: address,
      });
    });

    it('verification links work once and expire after 24 hours', async () => {
      const a = await signUp(ctx, { email: email(), password: PASSWORD });
      await verifyEmail(ctx, a.verificationToken);
      await expect(verifyEmail(ctx, a.verificationToken)).rejects.toEqual(expectCode('invalid'));

      const b = await signUp(ctx, { email: email(), password: PASSWORD });
      ctx.clock.advance(24 * HOUR + 1);
      await expect(verifyEmail(ctx, b.verificationToken)).rejects.toEqual(expectCode('invalid'));
    });

    it('resending replaces the old link and says nothing about unknown or verified emails', async () => {
      const address = email();
      const { verificationToken: first } = await signUp(ctx, {
        email: address,
        password: PASSWORD,
      });
      const resent = await resendVerification(ctx, address);
      expect(resent).not.toBeNull();
      await expect(verifyEmail(ctx, first)).rejects.toEqual(expectCode('invalid'));
      await verifyEmail(ctx, resent!.token);

      expect(await resendVerification(ctx, address)).toBeNull(); // already verified
      expect(await resendVerification(ctx, 'nobody@example.test')).toBeNull();
    });

    it('rejects garbage tokens', async () => {
      await expect(verifyEmail(ctx, 'not-a-real-token')).rejects.toEqual(expectCode('invalid'));
    });
  });

  describe('signing in', () => {
    it('gives the same error for a wrong password and an unknown email', async () => {
      const { email: address } = await verifiedUser();
      const wrong = await authenticate(ctx, { email: address, password: 'wrong password!' }).catch(
        (e: unknown) => e,
      );
      const unknown = await authenticate(ctx, {
        email: 'ghost@example.test',
        password: PASSWORD,
      }).catch((e: unknown) => e);
      expect(wrong).toMatchObject({
        code: 'unauthorized',
        message: 'Incorrect email or password.',
      });
      expect(unknown).toMatchObject({
        code: 'unauthorized',
        message: 'Incorrect email or password.',
      });
    });

    it('does the same hashing work for unknown emails (no timing leak)', async () => {
      await authenticate(ctx, { email: 'ghost@example.test', password: PASSWORD }).catch(
        () => undefined,
      );
      expect(hasher.verifyCalls).toBe(1);
    });

    it('treats email case-insensitively', async () => {
      const { email: address } = await verifiedUser();
      await expect(
        authenticate(ctx, { email: ` ${address.toUpperCase()} `, password: PASSWORD }),
      ).resolves.toBeTruthy();
    });
  });

  describe('sessions', () => {
    it('creates distinct sessions, storing only a hash of the token', async () => {
      const { user } = await verifiedUser();
      const a = await createSession(ctx, user.id);
      const b = await createSession(ctx, user.id);
      expect(a.token).not.toBe(b.token);
      const stored = await ctx.db.select().from(sessions).where(eq(sessions.userId, user.id));
      expect(stored.map((s) => s.id).sort()).toEqual([a.sessionId, b.sessionId].sort());
      expect(JSON.stringify(stored)).not.toContain(a.token);
    });

    it('resolves a valid token and rejects unknown ones', async () => {
      const { user } = await verifiedUser();
      const s = await createSession(ctx, user.id);
      expect(await authenticateSession(ctx, s.token)).toMatchObject({
        userId: user.id,
        renewed: false,
      });
      expect(await authenticateSession(ctx, 'forged-token')).toBeNull();
    });

    it('slides while in use and expires when idle', async () => {
      const { user } = await verifiedUser();
      const s = await createSession(ctx, user.id);
      ctx.clock.advance(16 * DAY); // under half the 30-day lifetime left
      const renewed = await authenticateSession(ctx, s.token);
      expect(renewed?.renewed).toBe(true);
      expect(renewed?.expiresAt.getTime()).toBe(ctx.clock.nowMs() + 30 * DAY);

      ctx.clock.advance(30 * DAY + 1); // idle past expiry
      expect(await authenticateSession(ctx, s.token)).toBeNull();
    });

    it('records when a session was last used, at most hourly', async () => {
      const { user } = await verifiedUser();
      const s = await createSession(ctx, user.id);
      const lastSeen = async () =>
        (
          await ctx.db.query.sessions.findFirst({ where: eq(sessions.id, s.sessionId) })
        )?.lastSeenAt?.getTime();
      const created = await lastSeen();
      ctx.clock.advance(30 * 60_000);
      await authenticateSession(ctx, s.token);
      expect(await lastSeen()).toBe(created); // within the hour: no write
      ctx.clock.advance(31 * 60_000);
      await authenticateSession(ctx, s.token);
      expect(await lastSeen()).toBe(ctx.clock.nowMs());
    });

    it('signs out one device or all of them', async () => {
      const { user } = await verifiedUser();
      const phone = await createSession(ctx, user.id);
      const laptop = await createSession(ctx, user.id);
      await endSession(ctx, phone.sessionId);
      expect(await authenticateSession(ctx, phone.token)).toBeNull();
      expect(await authenticateSession(ctx, laptop.token)).not.toBeNull();
      expect(await endAllSessions(ctx, user.id)).toBe(1);
      expect(await authenticateSession(ctx, laptop.token)).toBeNull();
    });

    it('purges expired sessions', async () => {
      const { user } = await verifiedUser();
      await createSession(ctx, user.id);
      ctx.clock.advance(31 * DAY);
      expect(await purgeExpiredSessions(ctx)).toBeGreaterThanOrEqual(1);
    });
  });

  describe('password reset', () => {
    it('sets a new password, signs out everywhere, and works only once', async () => {
      const { user, email: address } = await verifiedUser();
      const session = await createSession(ctx, user.id);
      const request = await requestPasswordReset(ctx, address);
      expect(request).not.toBeNull();

      await resetPassword(ctx, request!.token, 'a brand new passphrase');
      expect(await authenticateSession(ctx, session.token)).toBeNull();
      await expect(authenticate(ctx, { email: address, password: PASSWORD })).rejects.toEqual(
        expectCode('unauthorized'),
      );
      await expect(
        authenticate(ctx, { email: address, password: 'a brand new passphrase' }),
      ).resolves.toBeTruthy();
      await expect(resetPassword(ctx, request!.token, 'yet another passphrase')).rejects.toEqual(
        expectCode('invalid'),
      );
    });

    it('expires reset links after one hour', async () => {
      const { email: address } = await verifiedUser();
      const request = await requestPasswordReset(ctx, address);
      ctx.clock.advance(HOUR + 1);
      await expect(resetPassword(ctx, request!.token, 'a brand new passphrase')).rejects.toEqual(
        expectCode('invalid'),
      );
    });

    it('returns nothing for unknown or unverified emails', async () => {
      expect(await requestPasswordReset(ctx, 'ghost@example.test')).toBeNull();
      const unverified = email();
      await signUp(ctx, { email: unverified, password: PASSWORD });
      expect(await requestPasswordReset(ctx, unverified)).toBeNull();
    });

    it('applies the password rules to the new password', async () => {
      const { email: address } = await verifiedUser();
      const request = await requestPasswordReset(ctx, address);
      await expect(resetPassword(ctx, request!.token, 'password123')).rejects.toEqual(
        expectCode('invalid'),
      );
      // The token is not used up by a rejected attempt.
      await expect(
        resetPassword(ctx, request!.token, 'a brand new passphrase'),
      ).resolves.toBeTruthy();
    });
  });

  describe('profile and deletion', () => {
    it('returns the profile without secrets', async () => {
      const { user } = await verifiedUser();
      const profile = await getProfile(ctx.db, user.id);
      expect(profile).toMatchObject({ id: user.id, emailVerified: true });
      expect(profile).not.toHaveProperty('passwordHash');
    });

    it('deletes the account only with the right password', async () => {
      const { user } = await verifiedUser();
      await expect(deleteAccount(ctx, user.id, 'wrong password!')).rejects.toEqual(
        expectCode('unauthorized'),
      );
      await deleteAccount(ctx, user.id, PASSWORD);
      await expect(getProfile(ctx.db, user.id)).rejects.toEqual(expectCode('not_found'));
    });
  });
});
