// How many people can read at once? (Phase 10, docs/server.md)
//
//   LOAD_DATABASE_URL=<library kept by PERF_KEEP=1 pnpm perf:search> pnpm perf:load
//
// Starts the API and the built website, then lets more and more pretend readers in. Each opens the
// app, reads an article every few seconds, marks it read, sometimes searches, stars or looks at
// a folder, and keeps a live connection open, as the website does. Meanwhile new articles
// arrive the way the worker brings them. Everything shares this machine, the pretend readers
// included, so a real server of the same size does a little better. Test-only, never deployed.
import { spawn, type ChildProcess } from 'node:child_process';
import { Agent, request } from 'node:http';
import { loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';
import { createIdGenerator, systemClock, systemRandom } from '@colophon/contracts';
import { createSession, ingestFeedDocument, type AuthContext } from '@colophon/core';
import { createDatabase } from '@colophon/db';
import { sql } from 'drizzle-orm';

const url = process.env.LOAD_DATABASE_URL;
if (!url) throw new Error('LOAD_DATABASE_URL must point at a library kept by pnpm perf:search');
const STAGES = (process.env.LOAD_STAGES ?? '25,50,100,200,300').split(',').map(Number);
const STAGE_MS = Number(process.env.LOAD_STAGE_SECONDS ?? 45) * 1000;
/** Between two actions of one reader. People take longer; this is a hurried one. */
const THINK_MS = Number(process.env.LOAD_THINK_MS ?? 6000);
const API = 4900;
const WEB = 4901;

const { db, close } = createDatabase(url);
const ids = createIdGenerator(systemClock, systemRandom);
const context: AuthContext = {
  db,
  clock: systemClock,
  ids,
  hasher: { hash: () => Promise.reject(new Error('unused')), verify: () => Promise.resolve(false) },
};
const children: ChildProcess[] = [];
const start = (command: string, args: string[], cwd: string, env: Record<string, string>) => {
  const child = spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  children.push(child);
};
const agent = new Agent({ keepAlive: true, maxSockets: 2000 });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let times = new Map<string, number[]>();
let failed = new Map<string, number>();

function call(
  name: string,
  cookie: string,
  path: string,
  options: { method?: string; body?: unknown; port?: number } = {},
): Promise<string> {
  const began = performance.now();
  return new Promise((resolve) => {
    const done = (status: number, body: string) => {
      times.set(name, [...(times.get(name) ?? []), performance.now() - began]);
      if (status >= 400 || status === 0)
        failed.set(`${name} ${String(status)}`, (failed.get(`${name} ${String(status)}`) ?? 0) + 1);
      resolve(status < 400 ? body : '');
    };
    const req = request(
      {
        agent,
        host: '127.0.0.1',
        port: options.port ?? API,
        path,
        method: options.method ?? 'GET',
        headers: {
          cookie,
          origin: 'http://localhost:8080',
          'content-type': 'application/json',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          done(res.statusCode ?? 0, Buffer.concat(chunks).toString());
        });
      },
    );
    req.on('error', () => {
      done(0, '');
    });
    if (options.body !== undefined) req.write(JSON.stringify(options.body));
    req.end();
  });
}

let stopping = false;
async function reader(userId: string) {
  const { token } = await createSession(context, userId);
  const cookie = `colophon_session=${token}`;
  await sleep(Math.random() * THINK_MS);
  const live = request({
    host: '127.0.0.1',
    port: API,
    path: '/api/events/stream',
    headers: { cookie },
  });
  live.on('response', (res) => res.resume());
  live.on('error', () => undefined);
  live.end();
  const refresh = () => call('counts', cookie, '/api/counts');
  await call('page', cookie, '/', { port: WEB });
  const [, , , , list] = await Promise.all([
    call('me', cookie, '/api/me'),
    call('subscriptions', cookie, '/api/subscriptions'),
    call('folders', cookie, '/api/folders'),
    refresh(),
    call('list', cookie, '/api/entries?view=all&state=unread'),
  ]);
  let items = listed(list);
  for (let n = Math.floor(Math.random() * 20); !stopping; n += 1) {
    await sleep(THINK_MS * (0.5 + Math.random()));
    const id = items.shift();
    if (id === undefined || n % 8 === 0) {
      items = listed(await call('list', cookie, '/api/entries?view=all&state=unread'));
      await refresh();
    } else if (n % 10 === 3) {
      items = listed(await call('search', cookie, '/api/entries?view=all&q=kalo'));
    } else {
      await Promise.all([
        call('article', cookie, `/api/entries/${String(id)}`),
        call('open', cookie, '/api/entries/state', {
          method: 'POST',
          body: { ids: [id], action: n % 15 === 0 ? 'star' : 'open' },
        }),
      ]);
      await refresh();
    }
  }
  live.destroy();
}
const listed = (body: string) =>
  body === '' ? [] : (JSON.parse(body) as { items: { id: number }[] }).items.map((i) => i.id);

/** Two new articles a second, about 170,000 a day: more than 8,000 feeds publish. */
async function articlesArrive() {
  for (let n = 0; !stopping; n += 1) {
    await sleep(500);
    const key = `load-${String(systemClock.nowMs())}-${String(n)}`;
    await ingestFeedDocument(
      { db, clock: systemClock, ids },
      1 + (n % 5000),
      {
        title: null,
        siteUrl: null,
        description: null,
        lang: 'en',
        iconUrl: null,
        updatePeriodSeconds: null,
        entries: [
          {
            identityKey: key,
            guid: key,
            url: `https://load.example/${key}`,
            canonicalUrl: null,
            title: 'Kalo miren tosa',
            author: null,
            publishedAt: systemClock.now().toISOString(),
            publishedAtEstimated: false,
            summaryHtml: null,
            contentHtml: `<p>${'word '.repeat(600)}</p>`,
            enclosures: [],
          },
        ],
      },
      { fetchedAt: systemClock.now() },
    );
  }
}

const at = (values: number[], share: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
};

async function run() {
  start(process.execPath, ['--import', 'tsx', 'src/main.ts'], '.', {
    NODE_ENV: 'production',
    LOG_LEVEL: 'error',
    PORT: String(API),
    DATABASE_URL: url ?? '',
    SMTP_URL: 'smtp://127.0.0.1:1',
    S3_ENDPOINT: process.env.S3_TEST_ENDPOINT ?? 'http://127.0.0.1:8333',
    S3_BUCKET: 'load-test',
    S3_ACCESS_KEY_ID: 'dev-access-key',
    S3_SECRET_ACCESS_KEY: 'dev-secret-key',
    IMAGE_PROXY_KEYS: `load:${'x'.repeat(40)}`,
  });
  start(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-p', String(WEB)],
    '../web',
    {
      NODE_ENV: 'production',
    },
  );
  // Never measure an API that isn't there: every request would "finish" at once.
  for (let tries = 0; (await call('ready', '', '/api/health')) === ''; tries += 1) {
    if (tries > 30) throw new Error('the API did not start');
    await sleep(1000);
  }
  const { rows } = await db.execute<{ id: string }>(
    sql`select id from users where email like 'perf%' order by id`,
  );
  const people = rows.map((r) => r.id);
  const all: Promise<void>[] = [articlesArrive()];
  let inside = 0;
  for (const stage of STAGES) {
    for (; inside < stage; inside += 1) all.push(reader(people[inside % people.length] ?? ''));
    await sleep(THINK_MS + 4000); // Everybody is in and past the first page.
    times = new Map();
    failed = new Map();
    await sleep(STAGE_MS);
    const every = [...times.values()].flat();
    console.log(
      `\n${String(stage)} reading at once: ${String(Math.round(every.length / (STAGE_MS / 1000)))} requests/s, ` +
        `half within ${String(at(every, 0.5))} ms, 95% within ${String(at(every, 0.95))} ms, ` +
        `99% within ${String(at(every, 0.99))} ms, load ${(loadavg()[0] ?? 0).toFixed(1)}`,
    );
    console.log(
      `  95% by kind: ${[...times].map(([k, v]) => `${k} ${String(at(v, 0.95))}`).join(', ')} ms`,
    );
    if (failed.size > 0)
      console.log(`  failed: ${[...failed].map(([k, n]) => `${k} × ${String(n)}`).join(', ')}`);
  }
  stopping = true;
  await Promise.race([Promise.all(all), sleep(THINK_MS * 3)]);
}

try {
  await run();
} finally {
  for (const child of children) child.kill();
  agent.destroy();
  await close();
}
process.exit(0);
