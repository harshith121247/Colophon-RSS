import {
  baseEnv,
  databaseEnv,
  loadConfig,
  opsEnv,
  redisEnv,
  telemetryEnv,
  type Env,
} from '@colophon/config';
import { z } from 'zod';

export const schedulerEnvSchema = baseEnv
  .extend(opsEnv(9102).shape)
  .extend(telemetryEnv.shape)
  .extend(databaseEnv.shape)
  .extend(redisEnv.shape)
  .extend({
    SCHEDULER_TICK_MS: z.coerce.number().int().min(100).default(5000),
    SCHEDULER_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(200),
    SCHEDULER_MAX_BATCHES: z.coerce.number().int().min(1).default(10),
    /** How long a claim lasts before an unfinished feed is handed out again. */
    SCHEDULER_LEASE_SECONDS: z.coerce.number().int().min(60).default(1800),
  });

export function loadSchedulerConfig(env?: Env) {
  return loadConfig(schedulerEnvSchema, env);
}
