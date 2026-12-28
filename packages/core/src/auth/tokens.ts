import { createHash, randomBytes } from 'node:crypto';

/**
 * A new secret token (256 bits, URL-safe). Deliberately uses the OS's cryptographic random
 * source rather than the injectable `Random`: security tokens must never be predictable,
 * even by mistake in a misconfigured environment (ADR 0006).
 */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens are stored only as SHA-256 hashes; a database leak reveals no usable token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
