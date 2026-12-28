import { describe, expect, it } from 'vitest';
import { parseFeedDate } from './dates';

describe('parseFeedDate', () => {
  it.each([
    ['Wed, 01 Jan 2026 00:00:00 GMT', '2026-01-01T00:00:00.000Z'],
    ['Wed, 1 Jan 26 10:20 EST', '2026-01-01T15:20:00.000Z'],
    ['01 Jan 2026 10:20:30 +0530', '2026-01-01T04:50:30.000Z'],
    ['Mon, 21 Dec 2026 10:00:00 -0800', '2026-12-21T18:00:00.000Z'],
    ['Mon, 21 Dec 2026 10:00:00 PDT', '2026-12-21T17:00:00.000Z'],
    ['Wed, 01 Jan 2026 00:00:00 GMT+2', '2025-12-31T22:00:00.000Z'],
    ['Mi, 01 Jan 2026 00:00:00 +0100', '2025-12-31T23:00:00.000Z'],
    ['Tue, 3 June 2008 11:05:30 GMT', '2008-06-03T11:05:30.000Z'],
    ['Thu, 01 Jan 1998 00:00:00 GMT', '1998-01-01T00:00:00.000Z'],
    ['2026-01-01T10:00:00Z', '2026-01-01T10:00:00.000Z'],
    ['2026-01-01T10:00:00.123+05:30', '2026-01-01T04:30:00.000Z'],
    ['2026-01-01T10:00:00+02', '2026-01-01T08:00:00.000Z'],
    ['2026-01-01 10:00:00', '2026-01-01T10:00:00.000Z'],
    ['2026-01-01', '2026-01-01T00:00:00.000Z'],
    ['2026-1-1', '2026-01-01T00:00:00.000Z'],
    ['20260101T100000Z', '2026-01-01T10:00:00.000Z'],
    ['January 5, 2026 3:04 PM', '2026-01-05T15:04:00.000Z'],
    ['Jan 5, 2026 12:30 AM', '2026-01-05T00:30:00.000Z'],
    ['Tue, Jan 5, 2026', '2026-01-05T00:00:00.000Z'],
    ['1767225600', '2026-01-01T00:00:00.000Z'],
  ])('reads %s', (input, expected) => {
    expect(parseFeedDate(input)?.toISOString()).toBe(expected);
  });

  it.each([
    'garbage',
    '',
    '   ',
    'Thu, 01 Jan 2026 25:99:00 GMT',
    '2026-13-01',
    'Wed, 01 Foo 2026 00:00:00 GMT',
    'Wed, 01 Jan 2026 00:00:00 XYZZY',
    'x'.repeat(500),
  ])('rejects %s', (input) => {
    expect(parseFeedDate(input)).toBeNull();
  });

  it('accepts null and undefined', () => {
    expect(parseFeedDate(null)).toBeNull();
    expect(parseFeedDate(undefined)).toBeNull();
  });
});
