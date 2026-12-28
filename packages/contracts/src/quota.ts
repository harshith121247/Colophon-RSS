/**
 * A quota was reached: "not so much in total". The API answers 429 with this message.
 *
 * Lives in contracts (not rate-limit) so core services can enforce quotas without depending
 * on Redis-backed code.
 */
export class QuotaExceeded extends Error {
  readonly code = 'quota_exceeded';

  constructor(
    /** Which quota, e.g. `subscriptions`. */
    readonly quota: string,
    readonly limit: number,
    message: string,
  ) {
    super(message);
    this.name = 'QuotaExceeded';
  }
}

/**
 * Throws QuotaExceeded when adding `adding` more would exceed `limit`. `message` must be
 * user-readable, e.g. "You can follow up to 500 feeds."
 */
export function assertWithinQuota(
  quota: string,
  used: number,
  limit: number,
  message: string,
  adding = 1,
): void {
  if (used + adding > limit) throw new QuotaExceeded(quota, limit, message);
}
