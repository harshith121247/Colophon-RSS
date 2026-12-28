import type { FastifyRequest } from 'fastify';

/**
 * "Are you human?" check for sign-up and password reset. Off for now; a provider such as
 * Cloudflare Turnstile plugs in here before launch if bots become a problem.
 */
export interface BotCheck {
  isHuman(request: FastifyRequest): Promise<boolean>;
}

export const allowAllBotCheck: BotCheck = {
  isHuman: () => Promise.resolve(true),
};
