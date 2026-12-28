/**
 * Phase 7 exit criterion: search, lists and smart folders stay fast on a large library.
 *
 * `pnpm check` runs a small library so the harness itself stays tested; `pnpm perf:search`
 * runs the full one: 5,000,000 articles in 25,000 feeds, 500 readers with 150 feeds each.
 * PERF_ENTRIES, PERF_FEEDS, PERF_USERS and PERF_SUBS override the sizes.
 *
 * The library is generated inside Postgres (much faster than inserting from Node). Article
 * words come from a 5,000-word vocabulary picked log-uniformly, so a few words are in almost
 * every article and most are rare, as in real text. Timings are taken after one warm-up
 * pass, through the same core functions the API calls, and compared with the targets the
 * owner approved: 95% of searches under 300 ms, lists and smart folders under 150 ms, and
 * sidebar counts with 20 smart folders under 300 ms.
 *
 * A second pass counts the database pages and rows each request goes through and
 * checks them against BUDGET. That is the check CI relies on.
 */
import { performance } from 'node:perf_hooks';
import { createDatabase } from '@colophon/db';
import {
  createTestContext,
  startMigratedDatabase,
  type MigratedTestDatabase,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { getAllUnreadCounts, searchEntries } from '../index';

const ENTRIES = Number(process.env.PERF_ENTRIES ?? 20_000);
const FEEDS = Number(process.env.PERF_FEEDS ?? Math.max(50, Math.round(ENTRIES / 200)));
const USERS = Number(process.env.PERF_USERS ?? 20);
const SUBS = Math.min(Number(process.env.PERF_SUBS ?? 150), FEEDS);
const MEASURED_USERS = Math.min(USERS, 30);
const SMART_PER_USER = 20;
const VOCAB = 5000;
const BATCH = 250_000;
const DAYS = 365;

export const TARGETS_MS = { search: 300, list: 150, counts: 300 } as const;

/**
 * The most work one request may ask of the database. Unlike time, this doesn't depend on the
 * machine, so it is what CI fails on (ADR 0012). Two counts, because each misses something:
 * `pages` (8 KB blocks read, cached or not) and `rows` (index entries and rows scanned, which
 * catches sifting a huge word list that sits in few pages). Set at about 1.5 times what the
 * 5M-article library measured on 2026-12-23.
 */
const BUDGET = {
  search: { pages: 50_000, rows: 400_000 },
  list: { pages: 62_000, rows: 400_000 },
  counts: { pages: 140_000, rows: 210_000 },
} as const;

/**
 * PERF_TIMES=report prints the times without checking them. CI sets it: its shared machines
 * vary by a factor of two on identical code. Anywhere else the time targets are enforced.
 */
const ENFORCE_TIMES = process.env.PERF_TIMES !== 'report';

type PassMode = 'warm-up' | 'time' | 'work';

const log = (message: string) => {
  process.stdout.write(`[perf] ${message}\n`);
};

/** The word at a vocabulary rank (1 is the most common), built from syllables. */
function vocabWord(rank: number): string {
  const syllables = [
    'ka',
    'lo',
    'mi',
    'ren',
    'to',
    'sa',
    'vi',
    'dur',
    'pe',
    'nor',
    'ba',
    'li',
    'qua',
    'zen',
    'fo',
    'ri',
    'mal',
    'te',
    'gon',
    'su',
    'wex',
    'da',
    'pri',
    'lum',
    'cho',
    'ver',
    'ni',
    'sol',
    'tra',
    'ex',
  ];
  const n = rank - 1;
  const base = syllables.length;
  const a = syllables[n % base] ?? '';
  const b = syllables[Math.floor(n / base) % base] ?? '';
  const c = n >= base * base ? (syllables[Math.floor(n / (base * base)) % base] ?? '') : '';
  return `${a}${b}${c}`;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((x, y) => x - y);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(index, 0)] ?? 0;
}

describeIntegration('search speed (Phase 7 exit)', () => {
  let t: MigratedTestDatabase | undefined;

  // PERF_REUSE=<database url> times an existing library (from PERF_KEEP=1) without rebuilding.
  const reuse = process.env.PERF_REUSE;

  beforeAll(async () => {
    if (reuse) {
      const handle = createDatabase(reuse);
      t = { url: reuse, handle, db: handle.db, stop: () => handle.close() };
      return;
    }
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    // PERF_KEEP=1 leaves the library in place for EXPLAIN-ing slow queries.
    if (process.env.PERF_KEEP === '1' || reuse) {
      log(`kept database: ${t?.url ?? ''}`);
      await t?.handle.close();
      return;
    }
    await t?.stop();
  });

  it(
    `meets the speed targets on ${ENTRIES.toLocaleString('en')} articles`,
    async () => {
      const timed = createTestContext(t!.db, 7);
      const db = timed.db;
      const exec = (statement: ReturnType<typeof sql>) => db.execute(statement);
      const started = performance.now();
      const now = timed.clock.now();

      // ---- Build the library (unless reusing one) ----
      if (!reuse) {
        const words = Array.from({ length: VOCAB }, (_, i) => vocabWord(i + 1));
        // A plain table (not temporary: the pool may use another connection), looked up by
        // rank. Each word position draws its own rank once, log-uniform: rank 1 comes up
        // ~8% of the time, the rarest ~0.002%.
        await exec(sql`create table perf_vocab (rank int primary key, word text not null)`);
        await exec(sql`insert into perf_vocab select u.rank, u.word
        from unnest(string_to_array(${words.join(' ')}::text, ' ')) with ordinality as u(word, rank)`);
        const phrase = (length: number) => sql`(select string_agg(pv.word, ' ' order by w.i)
        from generate_series(1, ${length}::int + n * 0) w(i)
        cross join lateral (select least(${VOCAB}::int,
          greatest(1, floor(exp(random() * ln(${VOCAB}::float8)))::int + w.i * 0)) as r) rr
        join perf_vocab pv on pv.rank = rr.r)`;

        await exec(sql`insert into feeds (url, title, site_url, created_at, updated_at, next_fetch_at)
        select 'https://site' || f || '.example/feed', 'Feed ' || f, 'https://site' || f || '.example/', ${now}, ${now}, ${now}
        from generate_series(1, ${FEEDS}::int) f`);

        const msPerEntry = (DAYS * 86_400_000) / ENTRIES;
        for (let from = 1; from <= ENTRIES; from += BATCH) {
          const to = Math.min(ENTRIES, from + BATCH - 1);
          // `n * 0` ties each word to its row, so Postgres draws new words for every article.
          await exec(sql`insert into entries (feed_id, identity_key, url, title, author, lang, summary_html,
            content_hash, sanitizer_version, published_at, ingested_at, updated_at, search_vector)
          select feed_id, 'k' || n, 'https://site' || feed_id || '.example/p/' || n, title,
            'Author ' || (feed_id % 97), lang, '<p>' || summary || '</p>', md5(n::text), 2, at, at, at,
            setweight(to_tsvector(cfg, title), 'A') || setweight(to_tsvector(cfg, summary), 'B')
          from (
            select n, 1 + floor(random() * ${FEEDS}::int)::int as feed_id,
              ${now}::timestamptz - make_interval(secs => (${ENTRIES}::int - n) * ${msPerEntry / 1000}::float8) as at,
              case when random() < 0.85 then 'en' when random() < 0.66 then 'de' end as lang,
              ${phrase(6)} as title,
              ${phrase(20)} as summary
            from generate_series(${from}::int, ${to}::int) n
          ) g,
          lateral (select (case when lang = 'de' then 'colophon_simple' else 'colophon_en' end)::regconfig as cfg) c`);
          log(
            `entries ${to.toLocaleString('en')} / ${ENTRIES.toLocaleString('en')} (${((performance.now() - started) / 1000).toFixed(0)} s)`,
          );
        }

        // Readers: 150 feeds each, in 10 folders (two with a subfolder), caught up to a point
        // in the last month, with a few starred articles.
        await exec(sql`insert into users (id, email, email_verified_at, created_at, updated_at)
        select gen_random_uuid(), 'perf' || u || '@example.test', ${now}, ${now}, ${now} from generate_series(1, ${USERS}::int) u`);
        await exec(sql`insert into folders (id, user_id, name, position, created_at, updated_at)
        select gen_random_uuid(), id, 'Folder ' || f, f, ${now}, ${now}
        from users, generate_series(1, 10) f where email like 'perf%'`);
        await exec(sql`insert into folders (id, user_id, parent_id, name, position, created_at, updated_at)
        select gen_random_uuid(), user_id, id, 'Sub of ' || name, 0, ${now}, ${now}
        from folders where name in ('Folder 1', 'Folder 2')`);
        const perDay = Math.round(ENTRIES / DAYS);
        await exec(sql`insert into subscriptions (id, user_id, feed_id, folder_id, read_watermark_entry_id, created_at, updated_at)
        select gen_random_uuid(), u.id, f.feed_id,
          (select id from folders fo where fo.user_id = u.id order by random() + f.feed_id * 0 limit 1),
          greatest(0, ${ENTRIES}::int - floor(random() * 30)::int * ${perDay}::int), ${now}, ${now}
        from users u
        cross join lateral (select distinct 1 + floor(random() * ${FEEDS}::int)::int + 0 * length(u.email) as feed_id
          from generate_series(1, ${SUBS * 2}::int) limit ${SUBS}::int) f
        where u.email like 'perf%'`);
        // Fresh tables have no statistics; without them the next step scans per subscription.
        await exec(sql`analyze entries`);
        await exec(sql`analyze subscriptions`);
        await exec(sql`insert into entry_user_state (user_id, entry_id, starred_at, updated_at)
        select s.user_id, e.id, ${now}, ${now}
        from subscriptions s
        cross join lateral (select id from entries where feed_id = s.feed_id order by id desc limit 1 offset 3) e
        where random() < 0.3
        on conflict do nothing`);
        log(`readers ready (${((performance.now() - started) / 1000).toFixed(0)} s); analyzing`);
        await exec(sql`vacuum analyze`);
        log(`library built in ${((performance.now() - started) / 1000).toFixed(0)} s`);
      }

      // ---- What to time ----
      const users = (
        await exec(
          sql`select id from users where email like 'perf%' order by email limit ${MEASURED_USERS}`,
        )
      ).rows.map((r) => (r as { id: string }).id);
      const word = (from: number, to: number, i: number) =>
        vocabWord(from + ((i * 7919) % (to - from + 1)));
      const searches = (i: number) => [
        word(1, 20, i),
        word(100, 500, i),
        word(2000, 5000, i),
        `${word(100, 500, i)} ${word(100, 500, i + 1)}`,
        `"${word(1, 50, i)} ${word(1, 50, i + 1)}"`,
        `${word(50, 300, i)} folder:"Folder ${String(1 + (i % 10))}"`,
        `${word(20, 200, i)} -${word(1, 10, i)}`,
        `title:${word(100, 1000, i)}`,
        `${word(50, 500, i)} after:30d`,
        `${word(100, 500, i)} sort:relevant`,
        `${word(1, 100, i)} is:unread`,
      ];
      const smartQueries = (i: number) =>
        Array.from(
          { length: SMART_PER_USER },
          (_, k) =>
            [
              `folder:"Folder ${String(1 + ((i + k) % 10))}" is:unread`,
              `${word(50, 500, i + k)} is:unread`,
              `is:starred`,
              `${word(1, 200, i + k)} after:7d`,
              `lang:de ${word(1, 100, i + k)}`,
            ][k % 5] ?? 'is:unread',
        );

      for (const [i, userId] of reuse ? [] : users.entries()) {
        for (const [k, query] of smartQueries(i).entries()) {
          await exec(sql`insert into smart_folders (id, user_id, name, query, position, created_at, updated_at)
            values (gen_random_uuid(), ${userId}, ${`Smart ${String(k)}`}, ${query}, ${k}, ${now}, ${now})`);
        }
      }

      const timings = { search: [] as number[], list: [] as number[], counts: [] as number[] };
      const most = {
        search: { pages: 0, rows: 0 },
        list: { pages: 0, rows: 0 },
        counts: { pages: 0, rows: 0 },
      };
      const slowest: { kind: string; ms: number; what: string }[] = [];
      // One connection for the work pass, so its counters can be flushed after each request.
      const single = createDatabase(t!.url, { max: 1 });
      const workSoFar = async () => {
        await single.db.execute(sql`select pg_stat_force_next_flush()`);
        const { rows } = await single.db.execute<{ pages: string; rows: string }>(
          sql`select blks_hit + blks_read as pages, tup_returned as rows
              from pg_stat_database where datname = current_database()`,
        );
        return { pages: Number(rows[0]?.pages ?? 0), rows: Number(rows[0]?.rows ?? 0) };
      };
      // Compiling queries costs time but reads no pages, so a page budget would miss it coming back.
      const jit = await single.db.execute<{ jit: string }>(sql`show jit`);
      expect(jit.rows[0]?.jit).toBe('off');
      const heaviest: { kind: string; pages: number; rows: number; what: string }[] = [];

      const time = async (
        kind: keyof typeof timings,
        what: string,
        run: () => Promise<unknown>,
        mode: PassMode,
      ) => {
        if (mode === 'work') {
          const before = await workSoFar();
          await run();
          const after = await workSoFar();
          const pages = after.pages - before.pages;
          const rows = after.rows - before.rows;
          most[kind].pages = Math.max(most[kind].pages, pages);
          most[kind].rows = Math.max(most[kind].rows, rows);
          heaviest.push({ kind, pages, rows, what });
          return;
        }
        const at = performance.now();
        await run();
        const ms = performance.now() - at;
        if (mode === 'time') {
          timings[kind].push(ms);
          slowest.push({ kind, ms, what });
        }
      };

      const pass = async (record: PassMode) => {
        const ctx = record === 'work' ? { db: single.db, clock: timed.clock } : timed;
        for (const [i, userId] of users.entries()) {
          const smart = (
            await exec(
              sql`select id, query from smart_folders where user_id = ${userId} order by position`,
            )
          ).rows as { id: string; query: string }[];
          const folder = (
            await exec(sql`select id from folders where user_id = ${userId} and name = 'Folder 3'`)
          ).rows[0] as { id: string };
          for (const text of searches(i)) {
            await time(
              'search',
              text,
              () => searchEntries(ctx, userId, { text, limit: 50 }),
              record,
            );
          }
          await time(
            'list',
            'all unread',
            () => searchEntries(ctx, userId, { state: 'unread', limit: 50 }),
            record,
          );
          await time(
            'list',
            'folder unread',
            () =>
              searchEntries(ctx, userId, {
                view: `folder:${folder.id}`,
                state: 'unread',
                limit: 50,
              }),
            record,
          );
          await time(
            'list',
            'starred',
            () => searchEntries(ctx, userId, { view: 'starred', limit: 50 }),
            record,
          );
          for (const folder of smart.slice(0, 5)) {
            await time(
              'list',
              `smart folder [${folder.query}]`,
              () => searchEntries(ctx, userId, { view: `smart:${folder.id}`, limit: 50 }),
              record,
            );
          }
          await time('counts', 'sidebar counts', () => getAllUnreadCounts(ctx, userId), record);
        }
      };

      await pass('warm-up');
      await pass('time');
      await pass('work');
      await single.close();

      const report = (Object.keys(timings) as (keyof typeof timings)[]).map((kind) => ({
        kind,
        runs: timings[kind].length,
        p50: Math.round(percentile(timings[kind], 50)),
        p95: Math.round(percentile(timings[kind], 95)),
        max: Math.round(Math.max(...timings[kind])),
        target: TARGETS_MS[kind],
        work: most[kind],
        budget: BUDGET[kind],
      }));
      log(
        `library: ${ENTRIES.toLocaleString('en')} articles, ${FEEDS.toLocaleString('en')} feeds, ${String(USERS)} readers × ${String(SUBS)} feeds`,
      );
      for (const r of report) {
        log(
          `${r.kind.padEnd(7)} runs ${String(r.runs).padStart(4)}  p50 ${String(r.p50).padStart(5)} ms  p95 ${String(r.p95).padStart(5)} ms  max ${String(r.max).padStart(5)} ms  (target p95 < ${String(r.target)} ms${ENFORCE_TIMES ? '' : ', not enforced here'})`,
        );
        log(
          `          most pages ${String(r.work.pages)} (limit ${String(r.budget.pages)})  most rows ${String(r.work.rows)} (limit ${String(r.budget.rows)})`,
        );
      }
      for (const s of slowest.sort((a, b) => b.ms - a.ms).slice(0, 8)) {
        log(`  slow: ${s.kind} ${String(Math.round(s.ms))} ms  ${s.what}`);
      }
      for (const by of ['pages', 'rows'] as const) {
        for (const h of heaviest.sort((a, b) => b[by] - a[by]).slice(0, 4)) {
          log(`  most ${by}: ${h.kind} ${String(h[by])}  ${h.what}`);
        }
      }
      for (const r of report) {
        expect({
          kind: r.kind,
          withinBudget: r.work.pages <= r.budget.pages && r.work.rows <= r.budget.rows,
        }).toEqual({
          kind: r.kind,
          withinBudget: true,
        });
        if (!ENFORCE_TIMES) continue;
        expect({ kind: r.kind, underTarget: r.p95 < r.target }).toEqual({
          kind: r.kind,
          underTarget: true,
        });
      }
    },
    Number(process.env.PERF_TIMEOUT_MS ?? 600_000),
  );
});
