import { PASSWORD_MIN_LENGTH, emailSchema } from '@colophon/contracts';

/** Problems worth catching before asking the server; it checks everything again. */
export function emailProblem(email: string): string | undefined {
  if (email.trim() === '') return 'Enter your email address.';
  return emailSchema.safeParse(email).success
    ? undefined
    : 'That doesn’t look like an email address. Check for a typo.';
}

export function newPasswordProblem(password: string): string | undefined {
  if (password === '') return 'Choose a password.';
  return password.length < PASSWORD_MIN_LENGTH
    ? `Use at least ${String(PASSWORD_MIN_LENGTH)} characters. This has ${String(password.length)}.`
    : undefined;
}

export const passwordHint = `At least ${String(PASSWORD_MIN_LENGTH)} characters. A few unrelated words work well.`;
