import { describe, expect, it } from 'vitest';
import { QuotaExceeded, assertWithinQuota } from './errors';

describe('assertWithinQuota', () => {
  const msg = 'You can follow up to 3 feeds.';

  it('allows usage up to the limit', () => {
    expect(() => {
      assertWithinQuota('subscriptions', 2, 3, msg);
    }).not.toThrow();
  });

  it('throws a typed, user-readable error past the limit', () => {
    expect(() => {
      assertWithinQuota('subscriptions', 3, 3, msg);
    }).toThrow(QuotaExceeded);
    try {
      assertWithinQuota('subscriptions', 3, 3, msg);
    } catch (err) {
      expect(err).toMatchObject({
        code: 'quota_exceeded',
        quota: 'subscriptions',
        limit: 3,
        message: msg,
      });
    }
  });

  it('accounts for adding several at once', () => {
    expect(() => {
      assertWithinQuota('subscriptions', 1, 3, msg, 3);
    }).toThrow(QuotaExceeded);
  });
});
