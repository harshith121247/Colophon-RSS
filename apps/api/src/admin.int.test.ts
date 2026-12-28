/** The admin page's routes, blocking, the sign-up caps, the status page, and data export. */
import { HEALTH_REPORT_KEY } from '@colophon/contracts';
import { users } from '@colophon/db';
import { describeIntegration } from '@colophon/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  ORIGIN,
  PASSWORD,
  makeApp,
  startInfra,
  uniqueEmail,
  verifiedUser,
  type Infra,
  type TestApp,
} from './testing/app';

describeIntegration('admin API', () => {
  let infra: Infra | undefined;
  beforeAll(async () => {
    infra = await startInfra();
  }, 120_000);
  afterAll(async () => {
    await infra?.client.del(HEALTH_REPORT_KEY);
    await infra?.stop();
  });
  beforeEach(async () => {
    await infra!.client.del(HEALTH_REPORT_KEY);
    await infra!.db.db.execute(sql`truncate ${users} cascade`);
  });

  const app = (env?: Record<string, string>) => makeApp(infra!, env);
  const call = (
    t: TestApp,
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    cookie?: string,
    payload?: Record<string, unknown>,
  ) =>
    t.app.inject({
      method,
      url,
      headers: { origin: ORIGIN, ...(cookie === undefined ? {} : { cookie }) },
      ...(payload ? { payload } : {}),
    });
  const idOf = async (email: string) => {
    const [user] = await infra!.db.db.select().from(users).where(eq(users.email, email));
    return user!.id;
  };
  const admin = async (t: TestApp) => {
    const user = await verifiedUser(t);
    await infra!.db.db.update(users).set({ isAdmin: true }).where(eq(users.email, user.email));
    return user;
  };

  it('is closed to everyone but admins, and doesn’t say that it exists', async () => {
    const t = await app();
    const { cookie } = await verifiedUser(t);
    const id = '01890000-0000-7000-8000-000000000000';
    for (const [method, url, body] of [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/users'],
      ['PATCH', `/api/admin/users/${id}`, { blocked: true }],
      ['GET', '/api/admin/feeds'],
      ['POST', '/api/admin/feeds/1', { action: 'retry' }],
    ] as const) {
      expect([url, (await call(t, method, url, undefined, body)).statusCode]).toEqual([url, 401]);
      expect([url, (await call(t, method, url, cookie, body)).statusCode]).toEqual([url, 404]);
    }
  });

  it('nobody can make themselves an admin through their own settings', async () => {
    const t = await app();
    const { cookie, email } = await verifiedUser(t);
    await call(t, 'PATCH', '/api/me', cookie, { isAdmin: true, displayName: 'Eve' });
    const [user] = await infra!.db.db.select().from(users).where(eq(users.email, email));
    expect(user!.isAdmin).toBe(false);
    expect((await call(t, 'GET', '/api/me', cookie)).json()).toMatchObject({ isAdmin: false });
  });

  it('shows numbers and people, without passwords or what they read', async () => {
    const t = await app({ MAX_ACCOUNTS: '40' });
    const { cookie } = await admin(t);
    const other = await verifiedUser(t);
    const overview = await call(t, 'GET', '/api/admin/overview', cookie);
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({
      health: null,
      maxAccounts: 40,
      accounts: { total: 2, confirmed: 2 },
    });
    expect(overview.json<{ slowestTypicalMs: number }>().slowestTypicalMs).toBeGreaterThan(0);
    const found = await call(t, 'GET', `/api/admin/users?q=${other.email}`, cookie);
    expect(found.json<{ users: unknown[] }>().users).toMatchObject([{ email: other.email }]);
    expect(found.body).not.toMatch(/password|hash/i);
  });

  it('blocking signs a person out at once and closes every way back in', async () => {
    const t = await app();
    const { cookie } = await admin(t);
    const bad = await verifiedUser(t);
    const url = `/api/admin/users/${await idOf(bad.email)}`;
    const login = () =>
      call(t, 'POST', '/api/auth/login', undefined, { email: bad.email, password: PASSWORD });
    expect((await call(t, 'PATCH', url, cookie, { blocked: true })).statusCode).toBe(200);
    expect((await call(t, 'GET', '/api/me', bad.cookie)).statusCode).toBe(401);
    const refused = await login();
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toContain('blocked');
    // Only someone who knows the password learns that.
    const guess = { email: bad.email, password: 'not the password!' };
    expect((await call(t, 'POST', '/api/auth/login', undefined, guess)).body).not.toContain(
      'blocked',
    );
    expect((await call(t, 'PATCH', url, cookie, { blocked: false })).statusCode).toBe(200);
    expect((await login()).statusCode).toBe(200);
  });

  it('stops new accounts when Colophon is full, but not the people already here', async () => {
    const t = await app({ MAX_ACCOUNTS: '1' });
    const first = await verifiedUser(t);
    const body = { email: uniqueEmail(), password: PASSWORD };
    const full = await call(t, 'POST', '/api/auth/signup', undefined, body);
    expect(full.statusCode).toBeGreaterThanOrEqual(400);
    expect(full.json<{ error: { message: string } }>().error.message).toMatch(/full/i);
    expect((await call(t, 'GET', '/api/me', first.cookie)).statusCode).toBe(200);
  });

  it('never sends more emails a day than the mailbox allows', async () => {
    const t = await app({ LIMIT_EMAILS_PER_DAY: '1' });
    const signup = () =>
      call(t, 'POST', '/api/auth/signup', undefined, { email: uniqueEmail(), password: PASSWORD });
    expect((await signup()).statusCode).toBe(201);
    expect((await signup()).statusCode).toBe(429);
  });

  it('gives a reader their own data as a file', async () => {
    const t = await app();
    const { cookie, email } = await verifiedUser(t);
    const res = await call(t, 'GET', '/api/me/export', cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.json()).toMatchObject({ account: { email }, feeds: [], articles: [] });
    expect((await call(t, 'GET', '/api/me/export')).statusCode).toBe(401);
  });

  it('tells an outside watcher whether all is well, and nothing more', async () => {
    const t = await app();
    const status = () => call(t, 'GET', '/api/status');
    const report = (ok: boolean, minutesAgo = 0) =>
      infra!.client.set(
        HEALTH_REPORT_KEY,
        JSON.stringify({
          at: new Date(t.context.clock.nowMs() - minutesAgo * 60_000),
          checks: [{ id: 'disk', name: 'Room', ok, detail: 'secret detail' }],
        }),
      );
    expect((await status()).statusCode).toBe(503);
    await report(true);
    expect((await status()).statusCode).toBe(200);
    await report(true, 30); // The worker stopped looking.
    expect((await status()).statusCode).toBe(503);
    await report(false);
    const wrong = await status();
    expect(wrong.statusCode).toBe(503);
    expect(wrong.json()).toEqual({ status: 'trouble' });
  });
});
