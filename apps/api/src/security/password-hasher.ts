import { hash, verify } from '@node-rs/argon2';
import type { PasswordHasher } from '@colophon/core';

/**
 * argon2id in @node-rs/argon2. Its `Algorithm` is an ambient const enum, which cannot be
 * imported under isolatedModules, so the value (Algorithm.Argon2id = 2) is spelled out.
 */
const ARGON2ID = 2;

/** OWASP Password Storage Cheat Sheet minimum for argon2id: 19 MiB, 2 passes, 1 lane. */
export const OWASP_ARGON2ID = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

export function createArgon2Hasher(params: Argon2Params = OWASP_ARGON2ID): PasswordHasher {
  return {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-assignment -- see ARGON2ID
    hash: (password) => hash(password, { algorithm: ARGON2ID, ...params }),
    async verify(stored, password) {
      try {
        return await verify(stored, password);
      } catch {
        // A malformed stored hash must never let anyone in.
        return false;
      }
    },
  };
}
