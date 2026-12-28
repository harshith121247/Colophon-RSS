import { describeIntegration } from '@colophon/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from './migrate';
import { startMigratedDatabase, type MigratedTestDatabase } from './testing/index';

describeIntegration('migrations', () => {
  let t: MigratedTestDatabase | undefined;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  it('apply from an empty database and are idempotent', async () => {
    await expect(runMigrations(t!.url)).resolves.toBeUndefined();
  });

  it('create all 25 tables', async () => {
    const result = await t!.db.execute<{ name: string }>(sql`
      select c.relname as name from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
      order by c.relname`);
    expect(result.rows.map((r) => r.name)).toEqual([
      'ai_usage',
      'api_tokens',
      'auth_tokens',
      'entries',
      'entry_enclosures',
      'entry_links',
      'entry_revisions',
      'entry_tags',
      'entry_user_state',
      'feed_health_transitions',
      'feeds',
      'fetch_log',
      'folders',
      'import_jobs',
      'outbox',
      'quota_usage',
      'sessions',
      'smart_folders',
      'subscription_stats',
      'subscriptions',
      'tags',
      'user_events',
      'user_identities',
      'user_view_markers',
      'users',
    ]);
  });

  it('partition user_events and fetch_log by month, with a default partition', async () => {
    const result = await t!.db.execute<{ parent: string; child: string }>(sql`
      select p.relname as parent, c.relname as child from pg_inherits i
      join pg_class c on c.oid = i.inhrelid
      join pg_class p on p.oid = i.inhparent
      where c.relkind = 'r'
      order by p.relname, c.relname`);
    for (const parent of ['user_events', 'fetch_log']) {
      const children = result.rows.filter((r) => r.parent === parent).map((r) => r.child);
      expect(children).toContain(`${parent}_default`);
      // Current month plus two ahead.
      expect(children.filter((c) => /_y\d{4}m\d{2}$/.test(c))).toHaveLength(3);
    }
  });

  it('match the reviewed schema snapshot', async () => {
    // Columns, constraints, and indexes of non-partition tables. Any schema change shows up
    // here as a snapshot diff, which must be reviewed alongside its migration.
    const columns = await t!.db.execute<Record<string, string>>(sql`
      select c.table_name, c.column_name, c.data_type, c.is_nullable,
             coalesce(c.column_default, '') as column_default, c.is_identity
      from information_schema.columns c
      join pg_class k on k.relname = c.table_name and not k.relispartition
      join pg_namespace n on n.oid = k.relnamespace and n.nspname = c.table_schema
      where c.table_schema = 'public'
      order by c.table_name, c.ordinal_position`);
    const constraints = await t!.db.execute<Record<string, string>>(sql`
      select k.relname as table_name, con.conname, con.contype,
             pg_get_constraintdef(con.oid) as definition
      from pg_constraint con
      join pg_class k on k.oid = con.conrelid and not k.relispartition
      join pg_namespace n on n.oid = k.relnamespace and n.nspname = 'public'
      where con.contype in ('p', 'u', 'f', 'c')
      order by k.relname, con.conname`);
    const indexes = await t!.db.execute<Record<string, string>>(sql`
      select i.tablename, i.indexname, i.indexdef
      from pg_indexes i
      join pg_class k on k.relname = i.tablename and not k.relispartition
      where i.schemaname = 'public'
      order by i.tablename, i.indexname`);
    expect({
      columns: columns.rows,
      constraints: constraints.rows,
      indexes: indexes.rows,
    }).toMatchSnapshot();
  });

  it('enforce case-insensitive unique emails', async () => {
    await t!.db.execute(
      sql`insert into users (id, email) values ('00000000-0000-7000-8000-000000000001', 'A@Example.test')`,
    );
    await expect(
      t!.db.execute(
        sql`insert into users (id, email) values ('00000000-0000-7000-8000-000000000002', 'a@example.TEST')`,
      ),
    ).rejects.toThrow();
  });

  it('reject unknown feed health states', async () => {
    await expect(
      t!.db.execute(
        sql`insert into feeds (url, health_state) values ('https://x.test/a', 'sleepy')`,
      ),
    ).rejects.toThrow();
  });
});
