import { describeIntegration } from '@colophon/testing';
import { users } from '@colophon/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ORIGIN,
  PASSWORD,
  makeApp,
  sessionCookie,
  startInfra,
  tokenFromEmail,
  uniqueEmail,
  verifiedUser,
  type Infra,
  type TestApp,
} from './testing/app';
import { GOOGLE_CLIENT_ID, codeFor, fakeGoogle } from './testing/google';

const MINUTE = 60_000;

describeIntegration('signing in without a password', () => {
  let infra: Infra;
  beforeAll(async () => {
    infra = await startInfra();
  }, 120_000);
  afterAll(async () => {
    await infra.stop();
  });

  const post = (t: TestApp, url: string, payload: object = {}, cookie?: string) =>
    t.app.inject({
      method: 'POST',
      url,
      payload,
      headers: cookie ? { cookie, origin: ORIGIN } : {},
    });
  const get = (t: TestApp, url: string, cookie?: string) =>
    t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  const cookieOf = (res: Parameters<typeof sessionCookie>[0]) =>
    `colophon_session=${sessionCookie(res)!.value}`;
  const userRow = async (email: string) =>
    (await infra.db.db.select().from(users).where(eq(users.email, email)))[0];
  const link = async (t: TestApp, email: string) => {
    const res = await post(t, '/api/auth/link', { email, timezone: 'Asia/Kolkata' });
    expect(res.statusCode).toBe(202);
    return tokenFromEmail(t, email);
  };

  describe('with an emailed link', () => {
    it('opens an account for a new address, and signs in a known one', async () => {
      const t = await makeApp(infra);
      const email = uniqueEmail();
      const first = await post(t, '/api/auth/link/redeem', { token: await link(t, email) });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({
        email,
        emailVerified: true,
        hasPassword: false,
        timezone: 'Asia/Kolkata',
      });
      const again = await post(t, '/api/auth/link/redeem', { token: await link(t, email) });
      expect(again.json<{ id: string }>().id).toBe(first.json<{ id: string }>().id);
      expect((await get(t, '/api/me', cookieOf(again))).statusCode).toBe(200);
    });

    it('answers the same for known, new and full, and tells the owner by email', async () => {
      const t = await makeApp(infra);
      const known = await verifiedUser(t);
      const full = await makeApp(infra, { MAX_ACCOUNTS: '1' });
      const stranger = uniqueEmail();
      const answers = [
        await post(t, '/api/auth/link', { email: known.email }),
        await post(t, '/api/auth/link', { email: uniqueEmail() }),
        await post(full, '/api/auth/link', { email: stranger }),
      ];
      expect(new Set(answers.map((a) => `${String(a.statusCode)} ${a.body}`)).size).toBe(1);
      expect(full.mailer.lastTo(stranger)?.subject).toBe('Colophon is full at the moment');
      expect(await userRow(stranger)).toBeUndefined();
      // Being full never locks out somebody who already has an account.
      await post(full, '/api/auth/link', { email: known.email });
      expect(full.mailer.lastTo(known.email)?.subject).toBe('Your link to sign in to Colophon');
    });

    it('works once, for 15 minutes, and only the newest', async () => {
      const t = await makeApp(infra);
      const email = uniqueEmail();
      const old = await link(t, email);
      const newest = await link(t, email);
      const redeem = (token: string) => post(t, '/api/auth/link/redeem', { token });
      expect((await redeem(old)).statusCode).toBe(400);
      expect((await redeem(newest)).statusCode).toBe(200);
      const spent = await redeem(newest);
      expect(spent.statusCode).toBe(400);
      expect(sessionCookie(spent)).toBeUndefined();
      const late = await link(t, email);
      t.clock.advance(15 * MINUTE + 1);
      expect((await redeem(late)).statusCode).toBe(400);
    });

    it('is only good for signing in, and other links are not', async () => {
      const t = await makeApp(infra);
      const { email } = await verifiedUser(t);
      const signIn = await link(t, email);
      const reset = await post(t, '/api/auth/password/reset', {
        token: signIn,
        password: 'a stolen passphrase',
      });
      expect(reset.statusCode).toBe(400);
      expect((await post(t, '/api/auth/delete-account', { token: signIn })).statusCode).toBe(400);
      await post(t, '/api/auth/password/forgot', { email });
      const resetToken = tokenFromEmail(t, email);
      expect((await post(t, '/api/auth/link/redeem', { token: resetToken })).statusCode).toBe(400);
    });

    it('throws away a password somebody else chose for an unconfirmed address', async () => {
      const t = await makeApp(infra);
      const email = uniqueEmail();
      await post(t, '/api/auth/signup', { email, password: PASSWORD });
      await post(t, '/api/auth/link/redeem', { token: await link(t, email) });
      expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(
        401,
      );
    });

    it('keeps the password of a confirmed account', async () => {
      const t = await makeApp(infra);
      const { email } = await verifiedUser(t);
      const res = await post(t, '/api/auth/link/redeem', { token: await link(t, email) });
      expect(res.json()).toMatchObject({ hasPassword: true });
      expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(
        200,
      );
    });

    it('refuses a blocked reader', async () => {
      const t = await makeApp(infra);
      const { email } = await verifiedUser(t);
      const token = await link(t, email);
      await infra.db.db
        .update(users)
        .set({ disabledAt: t.clock.now() })
        .where(eq(users.email, email));
      const res = await post(t, '/api/auth/link/redeem', { token });
      expect(res.statusCode).toBe(403);
      expect(sessionCookie(res)).toBeUndefined();
    });

    it('limits links per address and per connection', async () => {
      const t = await makeApp(infra, { LIMIT_LINK_PER_IP_PER_HOUR: '5' });
      const email = uniqueEmail();
      for (let i = 0; i < 3; i++) await link(t, email);
      expect((await post(t, '/api/auth/link', { email })).statusCode).toBe(429);
      await link(t, uniqueEmail());
      expect((await post(t, '/api/auth/link', { email: uniqueEmail() })).statusCode).toBe(429);
    });

    it('ends the session of whoever used the browser before', async () => {
      const t = await makeApp(infra);
      const before = await verifiedUser(t);
      const token = await link(t, uniqueEmail());
      const res = await post(t, '/api/auth/link/redeem', { token }, before.cookie);
      expect(res.statusCode).toBe(200);
      expect((await get(t, '/api/me', before.cookie)).statusCode).toBe(401);
    });
  });

  describe('with Google', () => {
    async function withGoogle(env: Record<string, string> = {}) {
      const plain = await makeApp(infra, env);
      const { google, requests } = fakeGoogle(ORIGIN, plain.clock);
      const t = await makeApp(infra, env, { google, core: { clock: plain.clock } });
      return { t: { ...t, clock: plain.clock }, requests };
    }
    /** Leaves for Google; returns what it was sent and the browser's cookie. */
    async function begin(t: TestApp) {
      const res = await get(t, '/api/auth/google?timezone=Asia%2FKolkata');
      expect(res.statusCode).toBe(303);
      const sent = new URL(String(res.headers.location));
      const kept = res.cookies.find((c) => c.name === 'colophon_google')!;
      return { sent, kept, cookie: `colophon_google=${kept.value}` };
    }
    async function signIn(t: TestApp, claims: Record<string, unknown>) {
      const { sent, cookie } = await begin(t);
      const code = codeFor({ nonce: sent.searchParams.get('nonce'), ...claims });
      const state = sent.searchParams.get('state')!;
      return get(t, `/api/auth/google/callback?code=${code}&state=${state}`, cookie);
    }
    const person = (over: Record<string, unknown> = {}) => {
      const email = `${uniqueEmail().split('@')[0]!}@gmail.com`;
      return { sub: `sub-${email}`, email, name: 'Ada', ...over };
    };

    it('sends the browser to Google with what protects the round trip', async () => {
      const { t, requests } = await withGoogle();
      const { sent, kept } = await begin(t);
      expect(sent.origin).toBe('https://accounts.google.com');
      expect(Object.fromEntries(sent.searchParams)).toMatchObject({
        client_id: GOOGLE_CLIENT_ID,
        redirect_uri: `${ORIGIN}/api/auth/google/callback`,
        response_type: 'code',
        scope: 'openid email profile',
        code_challenge_method: 'S256',
      });
      expect(sent.href).not.toContain('test-secret');
      expect(kept).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax' });
      await signIn(t, person());
      expect(requests[0]).toMatchObject({
        url: 'https://oauth2.googleapis.com/token',
        form: { grant_type: 'authorization_code', client_secret: 'test-secret' },
      });
    });

    it('opens an account the first time and finds it again, even with a new address', async () => {
      const { t } = await withGoogle();
      const ada = person();
      const first = await signIn(t, ada);
      expect(first.headers.location).toBe(`${ORIGIN}/`);
      const me = (await get(t, '/api/me', cookieOf(first))).json<{ id: string }>();
      expect(me).toMatchObject({
        email: ada.email,
        displayName: 'Ada',
        hasPassword: false,
        emailVerified: true,
        timezone: 'Asia/Kolkata',
      });
      const second = await signIn(t, { ...ada, email: 'moved@elsewhere.test' });
      expect((await get(t, '/api/me', cookieOf(second))).json()).toMatchObject({ id: me.id });
    });

    it('connects to the account that already has the address, keeping its password', async () => {
      const { t } = await withGoogle();
      const ada = person();
      await verifiedUser(t, ada.email);
      const res = await signIn(t, ada);
      expect((await get(t, '/api/me', cookieOf(res))).json()).toMatchObject({
        email: ada.email,
        hasPassword: true,
      });
    });

    it('throws away a password somebody else chose for an unconfirmed address', async () => {
      const { t } = await withGoogle();
      const ada = person();
      await post(t, '/api/auth/signup', { email: ada.email, password: PASSWORD });
      await signIn(t, ada);
      const login = await post(t, '/api/auth/login', { email: ada.email, password: PASSWORD });
      expect(login.statusCode).toBe(401);
    });

    it('accepts an address Google runs for a school or company', async () => {
      const { t } = await withGoogle();
      const res = await signIn(t, person({ email: uniqueEmail(), hd: 'example.test' }));
      expect(res.headers.location).toBe(`${ORIGIN}/`);
    });

    it.each([
      ['an address Google does not run', { email: 'ada@elsewhere.test' }, 'link'],
      ['an unconfirmed address', { email_verified: false }, 'link'],
      ['a token for another app', { aud: 'another-app' }, 'failed'],
      ['a token from somebody else', { iss: 'https://evil.test' }, 'failed'],
      ['a token for another attempt', { nonce: 'n'.repeat(43) }, 'failed'],
      ['an expired token', { exp: 1000 }, 'failed'],
      ['no email', { email: undefined }, 'failed'],
    ])('refuses %s', async (_name, claims, note) => {
      const { t } = await withGoogle();
      const res = await signIn(t, person(claims));
      expect(res.headers.location).toBe(`${ORIGIN}/login?google=${note}`);
      expect(sessionCookie(res)).toBeUndefined();
    });

    it('only lets the browser that left come back, and says when the reader said no', async () => {
      const { t, requests } = await withGoogle();
      const { sent, cookie } = await begin(t);
      const state = sent.searchParams.get('state')!;
      const code = codeFor({ ...person(), nonce: sent.searchParams.get('nonce') });
      const callback = (query: string, c?: string) =>
        get(t, `/api/auth/google/callback?${query}`, c);
      for (const res of [
        await callback(`code=${code}&state=${state}`),
        await callback(`code=${code}&state=${'x'.repeat(state.length)}`, cookie),
        await callback(`code=${code}`, cookie),
        await callback(`code=${code}&state=${state}`, 'colophon_google=nonsense'),
      ]) {
        expect(res.headers.location).toBe(`${ORIGIN}/login?google=failed`);
        expect(sessionCookie(res)).toBeUndefined();
      }
      expect(requests).toEqual([]);
      const no = await callback(`error=access_denied&state=${state}`, cookie);
      expect(no.headers.location).toBe(`${ORIGIN}/login?google=stopped`);
    });

    it('turns away newcomers when full, and blocked readers', async () => {
      const full = await withGoogle({ MAX_ACCOUNTS: '1' });
      await verifiedUser(await makeApp(infra));
      expect((await signIn(full.t, person())).headers.location).toContain('google=full');
      const { t } = await withGoogle();
      const ada = person();
      await signIn(t, ada);
      await infra.db.db
        .update(users)
        .set({ disabledAt: t.clock.now() })
        .where(eq(users.email, ada.email));
      expect((await signIn(t, ada)).headers.location).toContain('google=blocked');
    });

    it('says so when the server has no Google key', async () => {
      const t = await makeApp(infra);
      for (const url of ['/api/auth/google', '/api/auth/google/callback?code=x&state=y'])
        expect((await get(t, url)).headers.location).toBe(`${ORIGIN}/login?google=off`);
    });
  });

  describe('without a password, later', () => {
    async function newcomer(t: TestApp) {
      const email = uniqueEmail();
      const res = await post(t, '/api/auth/link/redeem', { token: await link(t, email) });
      return { email, cookie: cookieOf(res) };
    }

    it('adds a password through the reset link', async () => {
      const t = await makeApp(infra);
      const { email } = await newcomer(t);
      await post(t, '/api/auth/password/forgot', { email });
      const token = tokenFromEmail(t, email);
      await post(t, '/api/auth/password/reset', { token, password: PASSWORD });
      expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(
        200,
      );
    });

    it('deletes the account through a link, and never without it', async () => {
      const t = await makeApp(infra);
      const { email, cookie } = await newcomer(t);
      const other = await newcomer(t);
      const guess = await t.app.inject({
        method: 'DELETE',
        url: '/api/me',
        payload: { password: 'x' },
        headers: { cookie, origin: ORIGIN },
      });
      expect(guess.statusCode).toBeGreaterThanOrEqual(400);
      expect((await post(t, '/api/me/delete-link')).statusCode).toBe(401);
      expect((await post(t, '/api/me/delete-link', {}, cookie)).statusCode).toBe(202);
      expect(await userRow(email)).toBeDefined();
      const token = tokenFromEmail(t, email);
      expect((await post(t, '/api/auth/delete-account', { token })).statusCode).toBe(204);
      expect(await userRow(email)).toBeUndefined();
      expect((await get(t, '/api/me', cookie)).statusCode).toBe(401);
      expect(await userRow(other.email)).toBeDefined();
      expect((await post(t, '/api/auth/delete-account', { token })).statusCode).toBe(400);
    });

    it('a deletion link expires after an hour', async () => {
      const t = await makeApp(infra);
      const { email, cookie } = await newcomer(t);
      await post(t, '/api/me/delete-link', {}, cookie);
      t.clock.advance(60 * MINUTE + 1);
      const token = tokenFromEmail(t, email);
      expect((await post(t, '/api/auth/delete-account', { token })).statusCode).toBe(400);
      expect(await userRow(email)).toBeDefined();
    });
  });
});
