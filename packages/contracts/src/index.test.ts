import { describe, expect, it } from 'vitest';
import { packageInfo, systemClock, systemRandom } from './index';

describe('@colophon/contracts', () => {
  it('exposes its package info', () => {
    expect(packageInfo.name).toBe('@colophon/contracts');
  });

  it('system clock returns consistent Date and millisecond values', () => {
    const before = Date.now();
    const ms = systemClock.nowMs();
    const date = systemClock.now();
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(date.getTime()).toBeGreaterThanOrEqual(ms);
  });

  it('system random stays within [0, 1)', () => {
    for (let i = 0; i < 100; i++) {
      const n = systemRandom.next();
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });
});
