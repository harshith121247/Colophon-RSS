import { describe, expect, it } from 'vitest';
import { MAX_HINT_MS, buildUserAgent, parseCacheMaxAge, parseRetryAfter } from './headers';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates relative to now', () => {
    expect(parseRetryAfter('120', NOW)).toBe(120_000);
    expect(parseRetryAfter('Thu, 01 Jan 2026 12:05:00 GMT', NOW)).toBe(300_000);
  });

  it('ignores garbage, clamps past dates to zero and huge values to a week', () => {
    expect(parseRetryAfter('soon', NOW)).toBeNull();
    expect(parseRetryAfter(undefined, NOW)).toBeNull();
    expect(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT', NOW)).toBe(0);
    expect(parseRetryAfter('99999999', NOW)).toBe(MAX_HINT_MS);
  });
});

describe('parseCacheMaxAge', () => {
  it('prefers s-maxage, then max-age, then Expires', () => {
    expect(parseCacheMaxAge('public, max-age=600, s-maxage=900', undefined, NOW)).toBe(900_000);
    expect(parseCacheMaxAge('max-age=600', 'Thu, 01 Jan 2026 13:00:00 GMT', NOW)).toBe(600_000);
    expect(parseCacheMaxAge(undefined, 'Thu, 01 Jan 2026 13:00:00 GMT', NOW)).toBe(3_600_000);
  });

  it('treats no-cache and no-store as "no hint"', () => {
    expect(parseCacheMaxAge('no-cache', 'Thu, 01 Jan 2026 13:00:00 GMT', NOW)).toBeNull();
    expect(parseCacheMaxAge('private, no-store', undefined, NOW)).toBeNull();
    expect(parseCacheMaxAge(undefined, 'garbage', NOW)).toBeNull();
  });
});

describe('buildUserAgent', () => {
  it('names us, gives a contact URL, and reports the subscriber count', () => {
    const ua = buildUserAgent('1.0', 'https://github.com/harshith121247/colophon-reader');
    expect(ua(1)).toBe(
      'Colophon/1.0 (+https://github.com/harshith121247/colophon-reader; 1 subscriber)',
    );
    expect(ua(12)).toBe(
      'Colophon/1.0 (+https://github.com/harshith121247/colophon-reader; 12 subscribers)',
    );
  });
});
