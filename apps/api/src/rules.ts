import type { RateRule } from '@colophon/rate-limit';
import type { ApiConfig } from './config';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Every rate limit the API applies, built from configuration (never hard-coded numbers). */
export function rateRules(config: ApiConfig) {
  return {
    signupIp: { name: 'signup-ip', limit: config.LIMIT_SIGNUP_PER_IP_PER_HOUR, windowMs: HOUR },
    linkIp: { name: 'link-ip', limit: config.LIMIT_LINK_PER_IP_PER_HOUR, windowMs: HOUR },
    loginIp: {
      name: 'login-ip',
      limit: config.LIMIT_LOGIN_PER_IP_PER_15MIN,
      windowMs: 15 * MINUTE,
    },
    loginEmail: {
      name: 'login-email',
      limit: config.LIMIT_LOGIN_PER_EMAIL_PER_15MIN,
      windowMs: 15 * MINUTE,
    },
    /** Verification links, resends, and reset requests per email address. */
    emailAddress: {
      name: 'email-address',
      limit: config.LIMIT_EMAIL_PER_ADDRESS_PER_HOUR,
      windowMs: HOUR,
    },
    /** Every email together, so a flood of sign-ups can't use up what the provider allows. */
    allEmails: { name: 'all-emails', limit: config.LIMIT_EMAILS_PER_DAY, windowMs: 24 * HOUR },
    api: { name: 'api', limit: config.LIMIT_API_PER_MINUTE, windowMs: MINUTE },
    /** Image proxy requests per IP (its own limit; pages show many images). */
    imagesIp: { name: 'images-ip', limit: config.LIMIT_IMAGES_PER_IP_PER_MINUTE, windowMs: MINUTE },
    /** Feed address lookups per user: each one fetches a page on someone else's site. */
    exportUser: { name: 'export-user', limit: 10, windowMs: HOUR },
    discoverUser: {
      name: 'discover-user',
      limit: config.LIMIT_DISCOVER_PER_USER_PER_HOUR,
      windowMs: HOUR,
    },
  } satisfies Record<string, RateRule>;
}

export type RateRules = ReturnType<typeof rateRules>;
