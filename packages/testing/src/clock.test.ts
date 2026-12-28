import { describe, expect, it } from 'vitest';
import { FakeClock, seededRandom } from './clock';

describe('FakeClock', () => {
  it('starts at the given time and only moves when advanced', () => {
    const clock = new FakeClock('2026-03-01T12:00:00Z');
    expect(clock.now().toISOString()).toBe('2026-03-01T12:00:00.000Z');
    clock.advance(90_000);
    expect(clock.now().toISOString()).toBe('2026-03-01T12:01:30.000Z');
    expect(clock.nowMs()).toBe(clock.now().getTime());
  });

  it('refuses to move backwards via advance', () => {
    expect(() => {
      new FakeClock().advance(-1);
    }).toThrow(RangeError);
  });

  it('rejects invalid start times', () => {
    expect(() => new FakeClock('not a date')).toThrow(RangeError);
  });
});

describe('seededRandom', () => {
  it('is deterministic for a seed', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const seqA = Array.from({ length: 5 }, () => a.next());
    const seqB = Array.from({ length: 5 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('differs between seeds and stays within [0, 1)', () => {
    const a = seededRandom(1);
    const b = seededRandom(2);
    expect(a.next()).not.toBe(b.next());
    for (let i = 0; i < 1000; i++) {
      const n = a.next();
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });
});
