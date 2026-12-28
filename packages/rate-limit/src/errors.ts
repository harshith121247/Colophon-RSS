/** A rate limit was hit: "not so fast". The API answers 429 with Retry-After. */
export class RateLimitExceeded extends Error {
  readonly code = 'rate_limited';

  constructor(
    /** Name of the rule that was hit, e.g. `login-email`. */
    readonly rule: string,
    readonly retryAfterMs: number,
    message = 'Too many attempts. Please wait a moment and try again.',
  ) {
    super(message);
    this.name = 'RateLimitExceeded';
  }
}

// Quotas are shared with core services, so they live in @colophon/contracts.
export { QuotaExceeded, assertWithinQuota } from '@colophon/contracts';
