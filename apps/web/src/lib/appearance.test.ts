import { DEFAULT_PREFERENCES } from '@colophon/contracts';
import { describe, expect, it } from 'vitest';
import { decodeLook, encodeLook, lookAttributes } from './appearance';

describe('the look cookie', () => {
  it('round-trips every setting', () => {
    const look = {
      ...DEFAULT_PREFERENCES,
      theme: 'dark',
      density: 'compact',
      textSize: 'largest',
      lineWidth: 'wide',
      articleFont: 'serif',
    } as const;
    expect(decodeLook(encodeLook(look))).toEqual(look);
  });

  it.each([undefined, '', 'x', '"><script>alert(1)</script>.a.b.c.d', '.....'])(
    'falls back to the defaults for %j',
    (value) => {
      expect(decodeLook(value)).toEqual(DEFAULT_PREFERENCES);
    },
  );

  it('keeps the parts it understands', () => {
    expect(decodeLook('dark.nonsense.large')).toEqual({
      ...DEFAULT_PREFERENCES,
      theme: 'dark',
      textSize: 'large',
    });
  });

  it('is light unless the reader chose otherwise', () => {
    expect(lookAttributes(DEFAULT_PREFERENCES)['data-theme']).toBe('light');
    const device = lookAttributes({ ...DEFAULT_PREFERENCES, theme: 'system' });
    expect(device['data-theme']).toBeUndefined();
  });
});
