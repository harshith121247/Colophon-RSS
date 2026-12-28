import type { Clock, Random } from './runtime';

/** Generates identifiers for user-facing records (ADR 0005). */
export interface IdGenerator {
  /** A UUIDv7: time-ordered (sorts by creation time) and unguessable. */
  uuidv7(): string;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/**
 * Creates a UUIDv7 generator (RFC 9562) from an injected clock and random source, so IDs
 * are deterministic in tests. Generated in the app rather than with Postgres 18's
 * `uuidv7()` so the database never decides IDs and older Postgres works in development.
 */
export function createIdGenerator(clock: Clock, random: Random): IdGenerator {
  const randomByte = () => Math.floor(random.next() * 256) & 0xff;
  return {
    uuidv7() {
      const bytes = new Uint8Array(16);
      // 48-bit big-endian Unix timestamp in milliseconds.
      let ms = clock.nowMs();
      for (let i = 5; i >= 0; i--) {
        bytes[i] = ms % 256;
        ms = Math.floor(ms / 256);
      }
      for (let i = 6; i < 16; i++) bytes[i] = randomByte();
      bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70; // version 7
      bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant
      const h = Array.from(bytes, (b) => HEX[b] ?? '00');
      return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h
        .slice(8, 10)
        .join('')}-${h.slice(10, 16).join('')}`;
    },
  };
}
