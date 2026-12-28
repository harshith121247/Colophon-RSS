/**
 * Runtime primitives that every package may depend on.
 *
 * Domain code must never read the wall clock or `Math.random()` directly (see CLAUDE.md §6).
 * Instead it receives a {@link Clock} and a {@link Random}, so tests can substitute
 * deterministic fakes from `@colophon/testing`.
 */

/** Source of the current time. Inject this instead of calling `Date.now()`. */
export interface Clock {
  /** Current time as a `Date` (UTC instant). */
  now(): Date;
  /** Current time in milliseconds since the Unix epoch. */
  nowMs(): number;
}

/** Source of randomness. Inject this instead of calling `Math.random()`. */
export interface Random {
  /** Uniformly distributed float in [0, 1). */
  next(): number;
}

/** The real clock. Only composition roots (app `main.ts` files) should reference it. */
export const systemClock: Clock = {
  now: () => new Date(),
  nowMs: () => Date.now(),
};

/** The real random source. Only composition roots should reference it. */
export const systemRandom: Random = {
  next: () => Math.random(),
};
