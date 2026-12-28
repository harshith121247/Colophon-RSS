// `pnpm db:migrate` — applies pending migrations to DATABASE_URL (from .env in development).
import { runMigrations } from '../src/migrate';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env or export it.');
  process.exit(1);
}

await runMigrations(url);
console.log('Migrations applied.');
