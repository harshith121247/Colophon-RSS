import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index';

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
/** A transaction handle; accepted anywhere a `Database` is. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
/** Either a database or an open transaction. */
export type Queryable = Database | Transaction;

export interface DatabaseHandle {
  db: Database;
  pool: pg.Pool;
  close: () => Promise<void>;
}

export interface DatabaseOptions {
  /** Maximum pooled connections (default 10). */
  max?: number;
}

/** Opens a connection pool and returns a typed Drizzle database. Call `close()` on shutdown. */
export function createDatabase(url: string, options: DatabaseOptions = {}): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 10,
    // JIT compiles "expensive-looking" plans to machine code before running them. For an
    // app's short queries that costs far more than it saves: it added 2 s to sidebar counts
    // that run in 80 ms without it (ADR 0012). Analytics would turn it back on per query.
    options: '-c jit=off',
  });
  const db = drizzle(pool, { schema });
  return { db, pool, close: () => pool.end() };
}
