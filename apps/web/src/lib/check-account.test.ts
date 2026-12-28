import { describe, expect, it } from 'vitest';
import { emailProblem, newPasswordProblem } from './check-account';

describe('account checks', () => {
  it.each(['', '   ', 'ada', 'ada@', 'ada@example', 'a b@example.com'])('refuses %j', (email) => {
    expect(emailProblem(email)).toBeTruthy();
  });

  it('accepts an ordinary address, spaces around it included', () => {
    expect(emailProblem(' ada@example.com ')).toBeUndefined();
  });

  it('says how long the password is', () => {
    expect(newPasswordProblem('')).toBe('Choose a password.');
    expect(newPasswordProblem('short')).toBe('Use at least 10 characters. This has 5.');
    expect(newPasswordProblem('ten chars!')).toBeUndefined();
  });
});
