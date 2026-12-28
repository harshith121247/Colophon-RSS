/**
 * The signed-in reader's account, shared by the API and the web app. Anything not listed in
 * these shapes is never sent.
 */
import { z } from 'zod';
import { RETURN_PACES } from './returning';

/** How the app looks for one reader. A missing or outdated value falls back to its default. */
export const preferencesSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']).catch('light').default('light'),
  density: z.enum(['comfortable', 'compact']).catch('comfortable').default('comfortable'),
  textSize: z.enum(['small', 'medium', 'large', 'largest']).catch('medium').default('medium'),
  lineWidth: z.enum(['narrow', 'medium', 'wide']).catch('medium').default('medium'),
  articleFont: z.enum(['serif', 'sans']).catch('sans').default('sans'),
  /** Whether the short first-visit guide was closed. */
  guideSeen: z.boolean().catch(false).default(false),
  /** How soon saved articles come back for another look. */
  returning: z.enum(RETURN_PACES).catch('usual').default('usual'),
});
export type Preferences = z.infer<typeof preferencesSchema>;
export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

/** Changes to some preferences. Unlike stored ones, a wrong value here is refused. */
export const preferencesPatchSchema = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']).optional(),
  density: z.enum(['comfortable', 'compact']).optional(),
  textSize: z.enum(['small', 'medium', 'large', 'largest']).optional(),
  lineWidth: z.enum(['narrow', 'medium', 'wide']).optional(),
  articleFont: z.enum(['serif', 'sans']).optional(),
  guideSeen: z.boolean().optional(),
  returning: z.enum(RETURN_PACES).optional(),
});
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** An IANA time zone, such as `Asia/Kolkata`. */
export const timezoneSchema = z.string().max(64).refine(isTimezone, 'Unknown time zone.');

const displayName = z.string().trim().min(1).max(100);

export const profileSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  timezone: z.string(),
  emailVerified: z.boolean(),
  createdAt: z.date(),
  /** May open the admin page. */
  isAdmin: z.boolean(),
  /** False for readers who only use a link or Google. */
  hasPassword: z.boolean(),
  preferences: preferencesSchema,
});
export type Profile = z.infer<typeof profileSchema>;

export const updateProfileRequestSchema = z.strictObject({
  displayName: displayName.nullable().optional(),
  timezone: timezoneSchema.optional(),
  preferences: preferencesPatchSchema.optional(),
});
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

/** Length is the rule that matters; the server also refuses very common passwords. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
const password = z.string().min(1).max(PASSWORD_MAX_LENGTH);
export const emailSchema = z.string().trim().max(254).pipe(z.email('Enter a valid email address.'));

export const signupRequestSchema = z.object({
  email: emailSchema,
  password,
  displayName: displayName.optional(),
  /** The browser's own zone. An unknown one is ignored rather than blocking sign-up. */
  timezone: timezoneSchema.optional().catch(undefined),
});
export const signInLinkRequestSchema = z.object({
  email: emailSchema,
  /** For a new account; an unknown one is ignored. */
  timezone: timezoneSchema.optional().catch(undefined),
});
/** The secret from a link in an email. */
export const linkTokenSchema = z.object({ token: z.string().min(1).max(200) });
export const loginRequestSchema = z.object({ email: emailSchema, password });
export const emailRequestSchema = z.object({ email: emailSchema });
export const resetPasswordRequestSchema = z.object({
  token: z.string().min(1).max(200),
  password,
});
export const changePasswordRequestSchema = z.object({
  currentPassword: password,
  newPassword: password,
});
export const deleteAccountRequestSchema = z.object({ password });
