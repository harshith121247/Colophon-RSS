import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

// Use the same .env as the other db commands (db:migrate, db:seed), if present.
const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

// drizzle-kit reads only `schema/kit.ts`. The partitioned tables (`user_events`,
// `fetch_log`) are deliberately excluded: drizzle-kit cannot create partitioned tables, so
// they live in a hand-written migration and are declared for querying in
// `schema/partitioned.ts` (ADR 0005).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/kit.ts',
  out: './migrations',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://colophon:colophon@localhost:5432/colophon',
  },
  strict: true,
  verbose: true,
});
