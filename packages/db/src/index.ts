/**
 * @colophon/db — Drizzle schema, migrations, and the database client. Holds no business
 * rules: state changes and their events are written by @colophon/core.
 */
export * from './schema/index';
export {
  createDatabase,
  type Database,
  type DatabaseHandle,
  type DatabaseOptions,
  type Queryable,
  type Schema,
  type Transaction,
} from './client';
export { MIGRATIONS_FOLDER, runMigrations } from './migrate';
