import 'fastify';

/** Every /api route must declare who may call it (checked when the route is registered). */
export type RouteAuth = 'public' | 'user' | 'admin';

export interface RequestAuth {
  userId: string;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: RouteAuth;
    /** Skip the general per-minute API limit (health checks). */
    skipApiRateLimit?: boolean;
  }
  interface FastifyRequest {
    /** The signed-in user, or null. Set by the session hook before every handler. */
    auth: RequestAuth | null;
  }
}
