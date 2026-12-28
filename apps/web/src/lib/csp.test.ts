import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

describe('buildCsp', () => {
  const policy = (dev = false, https = true) =>
    Object.fromEntries(
      buildCsp({ nonce: 'abc123', development: dev, https })
        .split('; ')
        .map((d) => {
          const [name = '', ...values] = d.split(' ');
          return [name, values];
        }),
    );

  it('allows only nonce scripts, own-origin images, and the embed players', () => {
    const p = policy();
    expect(p['script-src']).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    expect(p['img-src']).toEqual(["'self'", 'blob:']);
    expect(p['frame-src']).toEqual([
      'https://www.youtube-nocookie.com',
      'https://player.vimeo.com',
    ]);
    expect(p['object-src']).toEqual(["'none'"]);
    expect(p['base-uri']).toEqual(["'none'"]);
    expect(p['frame-ancestors']).toEqual(["'none'"]);
    expect(p['upgrade-insecure-requests']).toEqual([]);
  });

  it('never allows inline or eval in production', () => {
    const csp = buildCsp({ nonce: 'n', development: false, https: true });
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(policy(true)['script-src']).toContain("'unsafe-eval'");
  });

  it('only upgrades insecure requests when served over HTTPS', () => {
    expect(policy(false, false)['upgrade-insecure-requests']).toBeUndefined();
  });
});
