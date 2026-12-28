import {
  authEnv,
  baseEnv,
  databaseEnv,
  googleEnv,
  httpEnv,
  imageProxyEnv,
  limitsEnv,
  loadConfig,
  mailEnv,
  objectStorageEnv,
  redisEnv,
  telemetryEnv,
  type Env,
} from '@colophon/config';
import { z } from 'zod';

export const apiEnvSchema = baseEnv
  .extend(httpEnv(4000).shape)
  .extend(telemetryEnv.shape)
  .extend(databaseEnv.shape)
  .extend(redisEnv.shape)
  .extend(authEnv.shape)
  .extend(googleEnv.shape)
  .extend(mailEnv.shape)
  .extend(limitsEnv.shape)
  .extend({
    /** Live-update streams per reader (one per open tab); the oldest closes beyond this. */
    LIVE_MAX_CONNECTIONS_PER_USER: z.coerce.number().int().min(1).max(50).default(5),
  })
  .extend(objectStorageEnv.shape)
  .extend(imageProxyEnv.shape)
  .extend(
    z.object({
      /** Shown to image hosts in our User-Agent, as the worker does for feeds. */
      FETCHER_CONTACT_URL: z.url().default('https://github.com/harshith121247/colophon-reader'),
    }).shape,
  );

export type ApiConfig = ReturnType<typeof loadApiConfig>;

export function loadApiConfig(env?: Env) {
  return loadConfig(apiEnvSchema, env);
}
