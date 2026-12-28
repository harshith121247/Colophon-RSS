/**
 * The server looks at itself every few minutes (ADR 0018). Each check says in plain words what
 * it found; the admin page shows them and alert emails quote them.
 */
import { readFile, statfs } from 'node:fs/promises';
import { SERVER_ERRORS_KEY, type HealthCheck, type HealthReport } from '@colophon/contracts';
import {
  fetchesInLastHour,
  sanitizeBacklog,
  schedulerLagSeconds,
  type CoreContext,
} from '@colophon/core';
import { SANITIZER_VERSION } from '@colophon/content';
import { z } from 'zod';

export interface HealthDeps {
  core: CoreContext;
  redis: { get(key: string): Promise<string | null> };
  /** Jobs that gave up in the last hour, over all queues. */
  failedJobs: (since: number) => Promise<number>;
  /** Share of the disk still free, 0 to 1. */
  freeDisk?: () => Promise<number>;
  /** Written by the backup container after each backup; absent where there is none. */
  backupStatusFile?: string | undefined;
}

export const LIMITS = {
  lagMinutes: 30,
  failedJobs: 25,
  backlog: 50_000,
  /** With fewer fetches than this in an hour, a share says nothing. */
  fetches: 100,
  failedFetchShare: 0.6,
  freeDisk: 0.15,
  backupHours: 36,
  serverErrors: 20,
} as const;

const backupStatus = z.object({
  finishedAt: z.coerce.date(),
  bytes: z.number(),
  offsite: z.boolean(),
});
const percent = (share: number) => `${String(Math.round(share * 100))}%`;

export async function diskFree(path = '/'): Promise<number> {
  const { bavail, blocks } = await statfs(path);
  return blocks === 0 ? 1 : bavail / blocks;
}

export async function checkHealth(deps: HealthDeps): Promise<HealthReport> {
  const { core } = deps;
  const now = core.clock.nowMs();
  const [lag, backlog, fetches, failed, free, errors, backup] = await Promise.all([
    schedulerLagSeconds(core),
    sanitizeBacklog(core, SANITIZER_VERSION),
    fetchesInLastHour(core),
    deps.failedJobs(now - 3_600_000),
    (deps.freeDisk ?? diskFree)(),
    serverErrors(deps.redis, now),
    deps.backupStatusFile === undefined ? null : backupCheck(deps.backupStatusFile, now),
  ]);
  const failedShare = fetches.total === 0 ? 0 : fetches.failed / fetches.total;
  const checks: HealthCheck[] = [
    {
      id: 'fetching',
      name: 'Fetching feeds on time',
      ok: lag <= LIMITS.lagMinutes * 60,
      detail: `${String(Math.round(lag / 60))} minutes behind`,
    },
    {
      id: 'websites',
      name: 'Websites answering',
      ok: fetches.total < LIMITS.fetches || failedShare <= LIMITS.failedFetchShare,
      detail: `${String(fetches.failed)} of ${String(fetches.total)} fetches failed in the last hour`,
    },
    {
      id: 'articles',
      name: 'Preparing new articles',
      ok: backlog <= LIMITS.backlog,
      detail: `${String(backlog)} waiting`,
    },
    {
      id: 'jobs',
      name: 'Background work',
      ok: failed <= LIMITS.failedJobs,
      detail: `${String(failed)} jobs gave up in the last hour`,
    },
    {
      id: 'errors',
      name: 'Pages without errors',
      ok: errors <= LIMITS.serverErrors,
      detail: `${String(errors)} requests failed on our side in the last hour or two`,
    },
    {
      id: 'disk',
      name: 'Room on the disk',
      ok: free >= LIMITS.freeDisk,
      detail: `${percent(free)} free`,
    },
    ...(backup ? [backup] : []),
  ];
  return { at: core.clock.now(), checks };
}

/** This hour's and the last one's, so the turn of the hour doesn't hide a problem. */
async function serverErrors(redis: HealthDeps['redis'], now: number): Promise<number> {
  const hour = Math.floor(now / 3_600_000);
  const counts = await Promise.all(
    [hour, hour - 1].map((h) => redis.get(`${SERVER_ERRORS_KEY}:${String(h)}`)),
  );
  return counts.reduce((sum, n) => sum + Number(n ?? 0), 0);
}

async function backupCheck(file: string, now: number): Promise<HealthCheck> {
  const base = { id: 'backup', name: 'Nightly backup' };
  try {
    const { finishedAt, bytes, offsite } = backupStatus.parse(
      JSON.parse(await readFile(file, 'utf8')),
    );
    const hours = Math.max(0, (now - finishedAt.getTime()) / 3_600_000);
    return {
      ...base,
      // A copy on the same disk is lost together with the disk.
      ok: hours <= LIMITS.backupHours && bytes > 0 && offsite,
      detail: `last one ${String(Math.round(hours))} hours ago, ${String(Math.ceil(bytes / 1_048_576))} MB${offsite ? '' : ', but only on this server'}`,
    };
  } catch {
    return { ...base, ok: false, detail: 'there is no backup yet' };
  }
}
