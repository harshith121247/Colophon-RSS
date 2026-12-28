import { describe, expect, it } from 'vitest';
import { JOBS } from '../queues';
import { UnknownJobError, processSystemJob } from './system';

describe('processSystemJob', () => {
  it('completes the noop job', async () => {
    await expect(processSystemJob({ name: JOBS.system.noop })).resolves.toEqual({
      ok: true,
      job: 'noop',
    });
  });

  it('rejects unknown job names', async () => {
    await expect(processSystemJob({ name: 'mystery' })).rejects.toBeInstanceOf(UnknownJobError);
  });
});
