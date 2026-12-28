import { describe, expect, it } from 'vitest';
import { validatePassword } from './password-policy';
import { generateToken, hashToken } from './tokens';

const message = (fn: () => void) => {
  try {
    fn();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
};

describe('validatePassword', () => {
  it('accepts a long, uncommon password', () => {
    expect(
      message(() => {
        validatePassword('correct horse battery');
      }),
    ).toBeNull();
  });

  it('requires at least 10 characters', () => {
    expect(
      message(() => {
        validatePassword('short1!');
      }),
    ).toMatch(/at least 10/);
  });

  it('caps the length', () => {
    expect(
      message(() => {
        validatePassword('x'.repeat(257));
      }),
    ).toMatch(/at most 256/);
  });

  it.each(['password123', 'QWERTYUIOP', '1234567890', 'zzzzzzzzzzzz'])(
    'refuses common or repetitive passwords: %s',
    (pw) => {
      expect(
        message(() => {
          validatePassword(pw);
        }),
      ).toMatch(/too common/);
    },
  );

  it('refuses the email address as the password', () => {
    expect(
      message(() => {
        validatePassword('Reader@Example.test', 'reader@example.test');
      }),
    ).toMatch(/email/);
  });
});

describe('tokens', () => {
  it('generates distinct URL-safe tokens of 256 bits', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
  });

  it('hashes deterministically and irreversibly', () => {
    const token = generateToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toContain(token);
  });
});
