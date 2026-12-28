import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@colophon/contracts';
import { DomainError } from '../errors';

export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH };

/**
 * Frequently used passwords that meet the length rule. Breach lists are dominated by these;
 * refusing them stops the most common guessing attacks (NIST SP 800-63B §3.1.1.2).
 */
const COMMON = new Set([
  '1234567890',
  '0123456789',
  '12345678910',
  '1234567890a',
  'qwertyuiop',
  'qwertyuiop1',
  'qwerty1234',
  'qwerty12345',
  'qwerty123456',
  'password12',
  'password123',
  'password1234',
  'password!1',
  'passw0rd123',
  'iloveyou12',
  'iloveyou123',
  '1q2w3e4r5t',
  '1qaz2wsx3edc',
  'zaq12wsxcde3',
  'asdfghjkl1',
  'asdfghjkl;',
  'abcdefghij',
  'abcd123456',
  'abc1234567',
  'aaaaaaaaaa',
  '1111111111',
  '0000000000',
  '9876543210',
  'letmein123',
  'welcome123',
  'admin12345',
  'administrator',
  'changeme123',
  'football123',
  'baseball123',
  'monkey1234',
  'dragon1234',
  'sunshine123',
  'princess123',
  'superman123',
  'trustno1234',
  'starwars123',
  'whatever123',
  'computer123',
  'internet123',
  'michael123',
  'charlie123',
  'colophon123',
  'colophonrss',
]);

/**
 * Enforces the password rules and throws `invalid` with a readable message. Length is what
 * matters most; no character-class rules (they push people toward predictable patterns).
 */
export function validatePassword(password: string, email?: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new DomainError(
      'invalid',
      `Use at least ${String(PASSWORD_MIN_LENGTH)} characters for your password.`,
    );
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new DomainError(
      'invalid',
      `Passwords can be at most ${String(PASSWORD_MAX_LENGTH)} characters.`,
    );
  }
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) {
    throw new DomainError('invalid', 'That password is too common. Please choose another.');
  }
  if (lower === email?.trim().toLowerCase()) {
    throw new DomainError('invalid', 'Your password cannot be your email address.');
  }
}
