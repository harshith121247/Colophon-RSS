import { describe, expect, it } from 'vitest';
import { createIdGenerator } from './ids';
import type { Clock, Random } from './runtime';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function clockAt(ms: number): Clock & { set(ms: number): void } {
  let now = ms;
  return { now: () => new Date(now), nowMs: () => now, set: (v) => (now = v) };
}

function counterRandom(): Random {
  let n = 0;
  return { next: () => (n = (n + 0.137) % 1) };
}

describe('createIdGenerator().uuidv7', () => {
  it('produces RFC 9562 version-7 UUIDs', () => {
    const ids = createIdGenerator(clockAt(1_766_000_000_000), counterRandom());
    for (let i = 0; i < 100; i++) expect(ids.uuidv7()).toMatch(UUIDV7);
  });

  it('encodes the timestamp so IDs sort by creation time', () => {
    const clock = clockAt(1_766_000_000_000);
    const ids = createIdGenerator(clock, counterRandom());
    const earlier = ids.uuidv7();
    clock.set(1_766_000_000_001);
    const later = ids.uuidv7();
    expect(earlier < later).toBe(true);
    expect(earlier.replaceAll('-', '').slice(0, 12)).toBe(
      (1_766_000_000_000).toString(16).padStart(12, '0'),
    );
  });

  it('is deterministic for the same clock and random sequence', () => {
    const a = createIdGenerator(clockAt(1), counterRandom());
    const b = createIdGenerator(clockAt(1), counterRandom());
    expect([a.uuidv7(), a.uuidv7()]).toEqual([b.uuidv7(), b.uuidv7()]);
  });

  it('does not repeat within the same millisecond', () => {
    const ids = createIdGenerator(clockAt(5), { next: () => Math.random() });
    const seen = new Set(Array.from({ length: 1000 }, () => ids.uuidv7()));
    expect(seen.size).toBe(1000);
  });
});
