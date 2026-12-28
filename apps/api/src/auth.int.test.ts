import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ErrorBody } from './http';
import { createArgon2Hasher } from './security/password-hasher';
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

describeIntegration('auth API', () => {
  let infra: Infra | undefined;

  beforeAll(async () => {
    infra = await startInfra();
  }, 120_000);

  afterAll(async () => {
    await infra?.stop();
  });

  const app = (env?: Record<string, string>) => makeApp(infra!, env);
  const post = (t: TestApp, url: string, payload: unknown, headers: Record<string, string> = {}) =>
    t.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers });

  it('full journey: sign up, verify by email, use the session, sign out', async () => {
    const t = await app();
    const email = uniqueEmail();

    const signup = await post(t, '/api/auth/signup', { email, password: PASSWORD });
    expect(signup.statusCode).toBe(201);
    expect(t.mailer.lastTo(email)?.subject).toBe('Confirm your email for Colophon');

    const verify = await t.app.inject({
      method: 'GET',
      url: `/api/auth/verify?token=${tokenFromEmail(t, email)}`,
    });
    expect(verify.statusCode).toBe(303);
    expect(verify.headers.location).toBe(`${ORIGIN}/?verified=1`);
    const cookie = `colophon_session=${sessionCookie(verify)!.value}`;

    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email, emailVerified: true });
    expect(me.body).not.toContain('passwordHash');

    const logout = await post(t, '/api/auth/logout', {}, { cookie, origin: ORIGIN });
    expect(logout.statusCode).toBe(204);
    const after = await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(after.statusCode).toBe(401);
    expect(after.json<ErrorBody>()).toEqual({
      error: {
        code: 'unauthorized',
        message: 'Please sign in.',
        requestId: after.headers['x-request-id'],
      },
    });
  });

  it('sets the session cookie HttpOnly, Secure, and SameSite=Lax', async () => {
    const t = await app();
    const { email } = await verifiedUser(t);
    const res = await post(t, '/api/auth/login', { email, password: PASSWORD });
    expect(res.statusCode).toBe(200);
    expect(sessionCookie(res)).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
    });
  });

  it('refuses sign-in until the email is verified', async () => {
    const t = await app();
    const email = uniqueEmail();
    await post(t, '/api/auth/signup', { email, password: PASSWORD });
    const res = await post(t, '/api/auth/login', { email, password: PASSWORD });
    expect(res.statusCode).toBe(403);
    expect(res.json<ErrorBody>().error.code).toBe('forbidden');
  });

  it('sends invalid or used verification links back to the app with an error flag', async () => {
    const t = await app();
    const res = await t.app.inject({ method: 'GET', url: '/api/auth/verify?token=bogus' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${ORIGIN}/?verify=invalid`);
  });

  describe('no account fishing', () => {
    it('answers sign-up identically for new and existing emails, and tells the owner by email', async () => {
      const t = await app();
      const { email } = await verifiedUser(t);
      const again = await post(t, '/api/auth/signup', { email, password: 'another passphrase' });
      const fresh = await post(t, '/api/auth/signup', { email: uniqueEmail(), password: PASSWORD });
      expect(again.statusCode).toBe(fresh.statusCode);
      expect(again.json()).toEqual(fresh.json());
      expect(t.mailer.lastTo(email)?.subject).toBe('You already have a Colophon account');
    });

    it('answers "forgot password" identically for unknown and known emails', async () => {
      const t = await app();
      const { email } = await verifiedUser(t);
      const known = await post(t, '/api/auth/password/forgot', { email });
      const unknown = await post(t, '/api/auth/password/forgot', { email: uniqueEmail() });
      expect(known.statusCode).toBe(202);
      expect(unknown.statusCode).toBe(202);
      expect(known.json()).toEqual(unknown.json());
    });

    it('gives the same 401 for a wrong password and an unknown email', async () => {
      const t = await app();
      const { email } = await verifiedUser(t);
      const wrong = await post(t, '/api/auth/login', { email, password: 'not my password' });
      const unknown = await post(t, '/api/auth/login', {
        email: uniqueEmail(),
        password: PASSWORD,
      });
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      // Identical apart from each response's own request ID.
      const strip = (body: ErrorBody) => ({ code: body.error.code, message: body.error.message });
      expect(strip(wrong.json<ErrorBody>())).toEqual(strip(unknown.json<ErrorBody>()));
      expect(Object.keys(wrong.json<ErrorBody>().error).sort()).toEqual(
        Object.keys(unknown.json<ErrorBody>().error).sort(),
      );
    });
  });

  describe('sessions', () => {
    it('issues a new session on every sign-in and ends the old one (no session fixation)', async () => {
      const t = await app();
      const { email, cookie: first } = await verifiedUser(t);
      const res = await post(
        t,
        '/api/auth/login',
        { email, password: PASSWORD },
        { cookie: first, origin: ORIGIN },
      );
      const second = `colophon_session=${sessionCookie(res)!.value}`;
      expect(second).not.toBe(first);
      expect(
        (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: first } }))
          .statusCode,
      ).toBe(401);
      expect(
        (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: second } }))
          .statusCode,
      ).toBe(200);
    });

    it('signs out every device at once', async () => {
      const t = await app();
      const { email, cookie: phone } = await verifiedUser(t);
      const login = await post(t, '/api/auth/login', { email, password: PASSWORD });
      const laptop = `colophon_session=${sessionCookie(login)!.value}`;
      expect(
        (await post(t, '/api/auth/logout-all', {}, { cookie: laptop, origin: ORIGIN })).statusCode,
      ).toBe(204);
      expect(
        (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: phone } }))
          .statusCode,
      ).toBe(401);
    });
  });

  it('resets a password from the emailed link, ending all sessions', async () => {
    const t = await app();
    const { email, cookie } = await verifiedUser(t);
    await post(t, '/api/auth/password/forgot', { email });
    const token = tokenFromEmail(t, email);

    const reset = await post(t, '/api/auth/password/reset', {
      token,
      password: 'a brand new passphrase',
    });
    expect(reset.statusCode).toBe(204);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode,
    ).toBe(401);
    expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(401);
    expect(
      (await post(t, '/api/auth/login', { email, password: 'a brand new passphrase' })).statusCode,
    ).toBe(200);
  });

  describe('account deletion and isolation', () => {
    it("deletes only the signed-in user's account, and only with their password", async () => {
      const t = await app();
      const alice = await verifiedUser(t);
      const bob = await verifiedUser(t);
      const del = (cookie: string, password: string) =>
        t.app.inject({
          method: 'DELETE',
          url: '/api/me',
          payload: { password },
          headers: { cookie, origin: ORIGIN },
        });

      expect((await del(alice.cookie, 'wrong password!')).statusCode).toBe(401);
      expect((await del(alice.cookie, PASSWORD)).statusCode).toBe(204);

      expect(
        (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: alice.cookie } }))
          .statusCode,
      ).toBe(401);
      const bobMe = await t.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { cookie: bob.cookie },
      });
      expect(bobMe.json()).toMatchObject({ email: bob.email });
    });
  });

  describe('CSRF protection', () => {
    it('blocks state changes from another origin', async () => {
      const t = await app();
      const { cookie } = await verifiedUser(t);
      const res = await post(t, '/api/auth/logout', {}, { cookie, origin: 'https://evil.example' });
      expect(res.statusCode).toBe(403);
      expect(
        (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode,
      ).toBe(200);
    });

    it('blocks cookie-carrying state changes with no origin at all', async () => {
      const t = await app();
      const { cookie } = await verifiedUser(t);
      expect((await post(t, '/api/auth/logout', {}, { cookie })).statusCode).toBe(403);
    });

    it('accepts the referer when no Origin header is sent', async () => {
      const t = await app();
      const { cookie } = await verifiedUser(t);
      expect(
        (await post(t, '/api/auth/logout', {}, { cookie, referer: `${ORIGIN}/settings` }))
          .statusCode,
      ).toBe(204);
    });
  });

  describe('rate limits and abuse', () => {
    it('counts allowed and blocked decisions in metrics', async () => {
      const t = await app({ LIMIT_LOGIN_PER_IP_PER_15MIN: '1' });
      await post(t, '/api/auth/login', { email: uniqueEmail(), password: PASSWORD });
      await post(t, '/api/auth/login', { email: uniqueEmail(), password: PASSWORD });
      const metrics = await t.registry.metrics();
      expect(metrics).toMatch(
        /colophon_rate_limit_decisions_total\{[^}]*rule="login-ip"[^}]*outcome="allowed"[^}]*\} 1/,
      );
      expect(metrics).toMatch(
        /colophon_rate_limit_decisions_total\{[^}]*rule="login-ip"[^}]*outcome="blocked"[^}]*\} 1/,
      );
      expect(metrics).toContain('colophon_quota_rejections_total');
    });

    it('throttles password guessing per email, with Retry-After', async () => {
      const t = await app({ LIMIT_LOGIN_PER_EMAIL_PER_15MIN: '3' });
      const { email } = await verifiedUser(t);
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        statuses.push(
          (await post(t, '/api/auth/login', { email, password: `guess number ${String(i)}` }))
            .statusCode,
        );
      }
      expect(statuses).toEqual([401, 401, 401, 429]);
      const blocked = await post(t, '/api/auth/login', { email, password: PASSWORD });
      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

      t.clock.advance(31 * 60_000); // the window slides past
      expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(
        200,
      );
    });

    it('throttles password guessing per connection across many emails', async () => {
      const t = await app({ LIMIT_LOGIN_PER_IP_PER_15MIN: '2' });
      const results = [];
      for (let i = 0; i < 3; i++) {
        results.push(
          (await post(t, '/api/auth/login', { email: uniqueEmail(), password: PASSWORD }))
            .statusCode,
        );
      }
      expect(results).toEqual([401, 401, 429]);
    });

    it('limits sign-ups per connection', async () => {
      const t = await app({ LIMIT_SIGNUP_PER_IP_PER_HOUR: '2' });
      const results = [];
      for (let i = 0; i < 3; i++) {
        results.push(
          (await post(t, '/api/auth/signup', { email: uniqueEmail(), password: PASSWORD }))
            .statusCode,
        );
      }
      expect(results).toEqual([201, 201, 429]);
    });

    it('limits emails sent to one address (no inbox flooding)', async () => {
      const t = await app({ LIMIT_EMAIL_PER_ADDRESS_PER_HOUR: '2' });
      const { email } = await verifiedUser(t);
      const results = [];
      for (let i = 0; i < 3; i++) {
        results.push((await post(t, '/api/auth/password/forgot', { email })).statusCode);
      }
      expect(results).toEqual([202, 202, 429]);
    });

    it('applies the general per-minute API limit per user, but never to health checks', async () => {
      const t = await app({ LIMIT_API_PER_MINUTE: '3' });
      const { cookie } = await verifiedUser(t);
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        statuses.push(
          (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode,
        );
      }
      expect(statuses).toEqual([200, 200, 200, 429]);
      for (let i = 0; i < 5; i++) {
        expect((await t.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
      }
    });
  });

  describe('validation and route registry', () => {
    it('rejects malformed input with a readable 400', async () => {
      const t = await app();
      const res = await post(t, '/api/auth/signup', { email: 'not-an-email', password: PASSWORD });
      expect(res.statusCode).toBe(400);
      expect(res.json<ErrorBody>().error.code).toBe('invalid');
      expect(res.json<ErrorBody>().error.message).toMatch(/^email:/);
    });

    it('rejects weak passwords at sign-up with the policy message', async () => {
      const t = await app();
      const res = await post(t, '/api/auth/signup', {
        email: uniqueEmail(),
        password: 'password123',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ErrorBody>().error.message).toMatch(/too common/);
    });

    it('refuses to register an /api route that does not declare who may call it', async () => {
      const t = await app();
      expect(() => t.app.get('/api/forgot-to-declare', () => 'oops')).toThrow(
        /must declare config.auth/,
      );
    });
  });

  it('hashes with argon2id at the OWASP parameters in production', async () => {
    const hasher = createArgon2Hasher();
    const hash = await hasher.hash(PASSWORD);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await hasher.verify(hash, PASSWORD)).toBe(true);
    expect(await hasher.verify(hash, 'wrong password')).toBe(false);
    expect(await hasher.verify('not-a-hash', PASSWORD)).toBe(false);
  });

  it('tags every response and error with a server-generated request ID', async () => {
    const t = await app();
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { 'x-request-id': 'client-chosen' },
    });
    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.json<ErrorBody>().error.requestId).toBe(id);
    const missing = await t.app.inject({ method: 'GET', url: '/api/nope' });
    expect(missing.json<ErrorBody>().error.requestId).toBe(missing.headers['x-request-id']);
  });

  describe('account settings', () => {
    const patch = (t: TestApp, cookie: string, payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'PATCH',
        url: '/api/me',
        payload,
        headers: { cookie, origin: ORIGIN },
      });

    it('starts with default preferences and the browser time zone from sign-up', async () => {
      const t = await app();
      const email = uniqueEmail();
      await post(t, '/api/auth/signup', { email, password: PASSWORD, timezone: 'Asia/Kolkata' });
      const res = await t.app.inject({
        method: 'GET',
        url: `/api/auth/verify?token=${tokenFromEmail(t, email)}`,
      });
      const cookie = `colophon_session=${sessionCookie(res)!.value}`;
      const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      expect(me.json()).toMatchObject({
        timezone: 'Asia/Kolkata',
        preferences: {
          theme: 'light',
          density: 'comfortable',
          textSize: 'medium',
          lineWidth: 'medium',
          articleFont: 'sans',
          guideSeen: false,
        },
      });
    });

    it('does not let an unknown time zone block sign-up', async () => {
      const t = await app();
      const email = uniqueEmail();
      const res = await post(t, '/api/auth/signup', {
        email,
        password: PASSWORD,
        timezone: 'Mars/Olympus',
      });
      expect(res.statusCode).toBe(201);
    });

    it('changes only what is sent, and only for the signed-in reader', async () => {
      const t = await app();
      const a = await verifiedUser(t);
      const b = await verifiedUser(t);
      expect((await patch(t, a.cookie, { preferences: { theme: 'dark' } })).statusCode).toBe(200);
      const res = await patch(t, a.cookie, {
        displayName: '  Ada  ',
        preferences: { textSize: 'large' },
      });
      expect(res.json()).toMatchObject({
        displayName: 'Ada',
        preferences: { theme: 'dark', textSize: 'large', density: 'comfortable' },
      });
      const other = await t.app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { cookie: b.cookie },
      });
      expect(other.json()).toMatchObject({ displayName: null, preferences: { theme: 'light' } });
    });

    it.each([
      { preferences: { theme: 'neon' } },
      { preferences: { fontFamily: 'x' } },
      { timezone: 'Mars/Olympus' },
      { email: 'someone@else.test' },
      { emailVerified: true },
    ])('refuses %j', async (payload) => {
      const t = await app();
      const { cookie } = await verifiedUser(t);
      expect((await patch(t, cookie, payload)).statusCode).toBe(400);
    });

    it('changes the password, keeps this session, and ends the others and old reset links', async () => {
      const t = await app();
      const { email, cookie } = await verifiedUser(t);
      const login = await post(t, '/api/auth/login', { email, password: PASSWORD });
      const elsewhere = `colophon_session=${sessionCookie(login)!.value}`;
      await post(t, '/api/auth/password/forgot', { email });
      const resetToken = tokenFromEmail(t, email);
      const newPassword = 'a fresh long passphrase';
      const change = (currentPassword: string, next = newPassword) =>
        post(
          t,
          '/api/auth/password/change',
          { currentPassword, newPassword: next },
          { cookie, origin: ORIGIN },
        );

      expect((await change('not my password')).statusCode).toBe(401);
      expect((await change(PASSWORD, 'short')).statusCode).toBe(400);
      expect((await change(PASSWORD)).statusCode).toBe(204);

      const me = (c: string) =>
        t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: c } });
      expect((await me(cookie)).statusCode).toBe(200);
      expect((await me(elsewhere)).statusCode).toBe(401);
      expect(
        (
          await post(t, '/api/auth/password/reset', {
            token: resetToken,
            password: 'yet another one',
          })
        ).statusCode,
      ).toBe(400);
      expect((await post(t, '/api/auth/login', { email, password: PASSWORD })).statusCode).toBe(
        401,
      );
      expect((await post(t, '/api/auth/login', { email, password: newPassword })).statusCode).toBe(
        200,
      );
    });

    it('limits password guesses made with a stolen session', async () => {
      const t = await app({ LIMIT_LOGIN_PER_EMAIL_PER_15MIN: '2' });
      const { cookie } = await verifiedUser(t);
      const guess = () =>
        post(
          t,
          '/api/auth/password/change',
          { currentPassword: 'wrong guess', newPassword: 'a fresh long passphrase' },
          { cookie, origin: ORIGIN },
        );
      const statuses = [await guess(), await guess(), await guess()].map((r) => r.statusCode);
      expect(statuses).toEqual([401, 401, 429]);
      const del = await t.app.inject({
        method: 'DELETE',
        url: '/api/me',
        payload: { password: 'wrong guess' },
        headers: { cookie, origin: ORIGIN },
      });
      expect(del.statusCode).toBe(429);
    });
  });
});
