/**
 * Expected domain failures (CLAUDE.md §6). The API maps `code` to an HTTP status and shows
 * `message` to the user.
 *
 * `not_found` is also returned for records that exist but belong to someone else, so the
 * API never reveals whether another user's record exists.
 */
export type DomainErrorCode =
  | 'not_found'
  | 'conflict'
  | 'invalid'
  /** Not signed in, or wrong credentials. */
  | 'unauthorized'
  /** Signed in (or credentials correct) but not allowed, e.g. email not verified yet. */
  | 'forbidden';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/** True for a Postgres unique-constraint violation, however the driver wraps it. */
export function isUniqueViolation(err: unknown): boolean {
  let e: unknown = err;
  // Drizzle wraps driver errors; walk a few levels of `cause`.
  for (let depth = 0; depth < 5 && isRecord(e); depth++) {
    if (e.code === '23505') return true;
    e = e.cause;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
