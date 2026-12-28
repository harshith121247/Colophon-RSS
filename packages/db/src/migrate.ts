import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './client';

/** Absolute path of the SQL migrations shipped with this package. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Applies all pending migrations. Safe to run repeatedly: applied migrations are recorded
 * in `drizzle.__drizzle_migrations` and skipped.
 */
export async function runMigrations(url: string, migrationsFolder = MIGRATIONS_FOLDER) {
  const handle = createDatabase(url, { max: 1 });
  try {
    await migrate(handle.db, { migrationsFolder });
  } finally {
    await handle.close();
  }
}
