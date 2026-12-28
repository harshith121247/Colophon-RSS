/** The server noticing trouble and telling somebody, without nagging (ADR 0018). */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HealthReport } from '@colophon/contracts';
import { SERVER_ERRORS_KEY } from '@colophon/contracts';
import { feeds } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
} from '@colophon/db/testing';
import { describeIntegration, startTestRedis, type TestRedis } from '@colophon/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { sendAlerts } from './alerts';
import { checkHealth, diskFree, type HealthDeps } from './checks';

const MINUTE = 60_000;

describeIntegration('health', () => {
  let db: MigratedTestDatabase | undefined;
  let testRedis: TestRedis | undefined;
  let redis: Redis | undefined;
  let key = '';

  beforeAll(async () => {
    [db, testRedis] = await Promise.all([startMigratedDatabase(), startTestRedis()]);
    redis = new Redis(testRedis.url);
  }, 120_000);
  afterAll(async () => {
    await redis?.quit();
    await Promise.all([db?.stop(), testRedis?.stop()]);
  });
  beforeEach(async () => {
    key = `${testRedis!.prefix}alerts`;
    await redis!.del(key);
  });

  const wrong = (report: HealthReport) => report.checks.filter((c) => !c.ok).map((c) => c.id);

  it('finds late feeds, failing jobs, errors, a full disk and an old backup', async () => {
    const ctx = createTestContext(db!.db, 11);
    const file = join(await mkdtemp(join(tmpdir(), 'backup-')), 'status.json');
    const errors = new Map<string, string>();
    const deps = (over: Partial<HealthDeps> = {}): HealthDeps => ({
      core: ctx,
      redis: { get: (k) => Promise.resolve(errors.get(k) ?? null) },
      failedJobs: () => Promise.resolve(0),
      freeDisk: () => Promise.resolve(0.5),
      backupStatusFile: file,
      ...over,
    });
    expect(wrong(await checkHealth(deps()))).toEqual(['backup']);
    const write = (offsite: boolean) =>
      writeFile(file, JSON.stringify({ finishedAt: ctx.clock.now(), bytes: 5e6, offsite }));
    await write(false); // Would be lost together with the server.
    expect(wrong(await checkHealth(deps()))).toEqual(['backup']);
    await write(true);
    const fine = await checkHealth(deps());
    expect(wrong(fine)).toEqual([]);
    expect(fine.checks.map((c) => c.detail).join()).toContain('5 MB');
    // No backups set up at all (development): nothing to say.
    const without = await checkHealth(deps({ backupStatusFile: undefined }));
    expect(without.checks.map((c) => c.id)).not.toContain('backup');

    await factories(ctx).feed({ nextFetchAt: ctx.clock.now() });
    ctx.clock.advance(40 * MINUTE);
    errors.set(
      `${SERVER_ERRORS_KEY}:${String(Math.floor(ctx.clock.nowMs() / 3_600_000) - 1)}`,
      '21',
    );
    const bad = await checkHealth(
      deps({ failedJobs: () => Promise.resolve(26), freeDisk: () => Promise.resolve(0.05) }),
    );
    expect(wrong(bad)).toEqual(expect.arrayContaining(['fetching', 'jobs', 'errors', 'disk']));
    await db!.db.delete(feeds);
    ctx.clock.advance(48 * 60 * MINUTE);
    expect(wrong(await checkHealth(deps()))).toEqual(['backup']);
    expect(await diskFree()).toBeGreaterThan(0);
  });

  it('writes once something stays wrong, once a day after, and when it is over', async () => {
    const mails: { subject: string; text: string }[] = [];
    let now = Date.UTC(2026, 5, 1);
    const look = async (ok: boolean, minutes = 5) => {
      now += minutes * MINUTE;
      const report = {
        at: new Date(now),
        checks: [{ id: 'disk', name: 'Room on the disk', ok, detail: '5% free' }],
      };
      const send = (mail: (typeof mails)[number]) => {
        mails.push(mail);
        return Promise.resolve();
      };
      await sendAlerts(report, { redis: redis!, key, origin: 'https://read.example', send });
      return mails.length;
    };
    expect(await look(false)).toBe(0); // One bad moment.
    expect(await look(true)).toBe(0); // Over without anybody hearing of it.
    await look(false);
    expect(await look(false)).toBe(1);
    expect(mails[0]!.subject).toBe('Colophon needs a look: room on the disk');
    expect(mails[0]!.text).toContain('- Room on the disk: 5% free');
    expect(mails[0]!.text).toContain('https://read.example/admin');
    expect(await look(false)).toBe(1);
    expect(await look(false, 24 * 60)).toBe(2);
    expect(await look(true)).toBe(3);
    expect(mails[2]!.subject).toContain('fine again');
    expect(await look(true)).toBe(3);
  });

  it('tries again when the email could not be sent', async () => {
    const at = new Date(Date.UTC(2026, 5, 1));
    const report = { at, checks: [{ id: 'jobs', name: 'Background work', ok: false, detail: '' }] };
    const deps = { redis: redis!, key, origin: 'https://read.example' };
    const sent: string[] = [];
    const works = (m: { subject: string }) => Promise.resolve(void sent.push(m.subject));
    await sendAlerts(report, { ...deps, send: works });
    await expect(
      sendAlerts(report, { ...deps, send: () => Promise.reject(new Error('no mail')) }),
    ).rejects.toThrow('no mail');
    await sendAlerts(report, { ...deps, send: works });
    expect(sent).toHaveLength(1);
  });
});
