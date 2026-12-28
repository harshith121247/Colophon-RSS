import { describe, expect, it } from 'vitest';
import { site } from './site';

describe('site metadata', () => {
  it('has a name and description', () => {
    expect(site.name.length).toBeGreaterThan(0);
    expect(site.description.length).toBeGreaterThan(0);
  });
});
