import { describe, expect, it } from 'vitest';
import { packageInfo } from './index';

describe('@colophon/ai', () => {
  it('exposes its package info', () => {
    expect(packageInfo.name).toBe('@colophon/ai');
  });
});
