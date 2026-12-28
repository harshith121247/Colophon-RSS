import { describe, expect, it } from 'vitest';
import { loadSchedulerConfig } from './config';
import { priorityFor } from './tick';

const env = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('scheduler config', () => {
  it('has sensible defaults and rejects tiny intervals', () => {
    expect(loadSchedulerConfig(env)).toMatchObject({
      SCHEDULER_TICK_MS: 5000,
      SCHEDULER_BATCH_SIZE: 200,
      SCHEDULER_LEASE_SECONDS: 1800,
    });
    expect(() => loadSchedulerConfig({ ...env, SCHEDULER_TICK_MS: '5' })).toThrow();
    expect(() => loadSchedulerConfig({})).toThrow();
  });
});

describe('priorityFor', () => {
  const claim = (readersActiveAt: Date | null) => ({
    feedId: 1,
    claimToken: 't',
    fetchUrl: 'https://x.test/',
    etag: null,
    lastModified: null,
    bodyHash: null,
    subscriberCount: 1,
    readersActiveAt,
  });
  const now = Date.UTC(2026, 0, 1);

  it('puts feeds with readers from the last day first', () => {
    expect(priorityFor(claim(new Date(now - 3600_000)), now)).toBe(1);
    expect(priorityFor(claim(new Date(now - 3 * 86_400_000)), now)).toBe(5);
    expect(priorityFor(claim(null), now)).toBe(5);
  });
});
