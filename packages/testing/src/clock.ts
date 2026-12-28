import type { Clock, Random } from '@colophon/contracts';

/**
 * A clock that only moves when told to. Use it in every test that involves time so
 * results are deterministic and no test ever sleeps.
 */
export class FakeClock implements Clock {
  #ms: number;

  constructor(start: Date | string | number = '2026-01-01T00:00:00.000Z') {
    this.#ms = new Date(start).getTime();
    if (Number.isNaN(this.#ms)) throw new RangeError(`Invalid start time: ${String(start)}`);
  }

  now(): Date {
    return new Date(this.#ms);
  }

  nowMs(): number {
    return this.#ms;
  }

  /** Moves time forward by `ms` milliseconds. */
  advance(ms: number): void {
    if (ms < 0) throw new RangeError('FakeClock cannot move backwards; use set()');
    this.#ms += ms;
  }

  /** Jumps to an absolute time. */
  set(time: Date | string | number): void {
    this.#ms = new Date(time).getTime();
  }
}

/**
 * Deterministic random source (mulberry32). The same seed always yields the same sequence.
 */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}
