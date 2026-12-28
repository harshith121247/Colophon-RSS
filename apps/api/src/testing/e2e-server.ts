// The server behind the browser tests (`pnpm test:e2e`): the real API on a throwaway database,
// and one address that serves the API and the website together, as Caddy does in production.
// Emails go to memory; /__test/token reads the newest link. Test-only, never deployed.
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import {
  HEALTH_REPORT_KEY,
  createIdGenerator,
  systemClock,
  systemRandom,
} from '@colophon/contracts';
import { users } from '@colophon/db';
import { eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, startInfra, tokenFromEmail, type TestApp } from './app';
import { codeFor, fakeGoogle } from './google';
import { sampleSites, type SampleArticle } from './e2e-library';

const PORT = Number(process.env.E2E_PORT ?? 8099);
const API_PORT = PORT + 1;
const WEB_PORT = PORT + 2;
const ORIGIN = `http://localhost:${String(PORT)}`;

const infra = await startInfra();
const holder: { t?: TestApp } = {};
const app = () => {
  if (!holder.t) throw new Error('not started');
  return holder.t;
};
const sites = sampleSites(
  () => app().context,
  async (notice) => {
    await app().redis.publish(app().liveChannel, JSON.stringify(notice));
  },
);
/** The smallest picture a browser will really draw. */
const TINY_PICTURE = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
/** Screenshots can show real photographs; tests get a tiny one. */
const photos = process.env.E2E_PHOTOS;
const t = await makeApp(
  infra,
  {
    APP_ORIGIN: ORIGIN,
    COOKIE_SECURE: 'false',
    // Every test signs up from the same address.
    LIMIT_SIGNUP_PER_IP_PER_HOUR: '1000',
    LIMIT_LOGIN_PER_IP_PER_15MIN: '1000',
    LIMIT_LINK_PER_IP_PER_HOUR: '1000',
    LIMIT_API_PER_MINUTE: '5000',
  },
  {
    // Browsers drop cookies that expired in the fake clock's past.
    core: { clock: systemClock, ids: createIdGenerator(systemClock, systemRandom) },
    feeds: { resolver: sites.resolver },
    google: fakeGoogle(ORIGIN, systemClock, `${ORIGIN}/__test/google`).google,
    images: {
      fetcher: {
        fetch: async ({ url }) => {
          const name = new URL(url).pathname.replaceAll('/', '');
          const body = photos ? await readFile(join(photos, name)) : TINY_PICTURE;
          return { kind: 'ok', body } as never;
        },
      },
    },
  },
);
holder.t = t;
const imports = setInterval(() => void sites.runWaitingImports(), 400);
await t.app.listen({ host: '127.0.0.1', port: API_PORT });

const readJson = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
};

const front = createServer((req: IncomingMessage, res) => {
  const url = new URL(req.url ?? '/', ORIGIN);
  if (url.pathname === '/__test/token') {
    try {
      res.end(tokenFromEmail(t, url.searchParams.get('email') ?? ''));
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  // Google's own page, in place of the real one: choose an address, or say no.
  if (url.pathname === '/__test/google') {
    const [back, state, nonce] = ['redirect_uri', 'state', 'nonce'].map(
      (name) => url.searchParams.get(name) ?? '',
    );
    const email = url.searchParams.get('email');
    if (email === null) {
      const fields = [...url.searchParams].map(
        ([name, value]) => `<input type="hidden" name="${name}" value="${value}">`,
      );
      res.setHeader('content-type', 'text/html');
      res.end(
        `<title>Pretend Google</title><form>${fields.join('')}<label>Account <input name="email"></label><button>Continue</button></form>`,
      );
      return;
    }
    const answer = new URL(back ?? '');
    answer.searchParams.set('state', state ?? '');
    if (email === '') answer.searchParams.set('error', 'access_denied');
    else
      answer.searchParams.set(
        'code',
        codeFor({ sub: `google-${email}`, email, nonce, hd: 'example.test', name: 'Ada' }),
      );
    res.writeHead(302, { location: answer.href }).end();
    return;
  }
  // Makes an account an admin, with a health report as the worker would leave it.
  if (url.pathname === '/__test/admin') {
    void (async () => {
      const { email, checks } = (await readJson(req)) as { email: string; checks: unknown[] };
      await infra.db.db.update(users).set({ isAdmin: true }).where(eq(users.email, email));
      await t.redis.set(HEALTH_REPORT_KEY, JSON.stringify({ at: new Date(), checks }));
      res.end('ok');
    })().catch((error: unknown) => {
      res.writeHead(500).end(String(error));
    });
    return;
  }
  // As if a while had passed for one reader, and the nightly count had run since.
  if (url.pathname === '/__test/later') {
    void (async () => {
      const { email, days } = (await readJson(req)) as { email: string; days: number };
      await sites.passTime(email, days);
      res.end('ok');
    })().catch((error: unknown) => {
      res.writeHead(500).end(String(error));
    });
    return;
  }
  if (url.pathname === '/__test/site' || url.pathname === '/__test/arrive') {
    void (async () => {
      const body = (await readJson(req)) as {
        host: string;
        titles?: string[];
        articles: SampleArticle[];
        broken?: boolean;
        feedUrl?: string;
        iconUrl?: string;
      };
      if (url.pathname === '/__test/site')
        await sites.add(body.host, body.titles ?? [body.host], body.articles, {
          ...(body.broken ? { healthState: 'dead', lastErrorClass: 'http_4xx' } : {}),
          ...(body.feedUrl ? { url: body.feedUrl } : {}),
          ...(body.iconUrl ? { siteIconUrl: body.iconUrl } : {}),
        });
      else if (body.articles[0]) await sites.arrive(body.host, body.articles[0]);
      res.end('ok');
    })().catch((error: unknown) => {
      res.writeHead(500).end(String(error));
    });
    return;
  }
  const upstream = httpRequest(
    {
      host: '127.0.0.1',
      port: url.pathname.startsWith('/api/') ? API_PORT : WEB_PORT,
      method: req.method,
      path: req.url,
      headers: req.headers,
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
front.listen(PORT, () => {
  console.log(`browser tests: ${ORIGIN}`);
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(imports);
  front.closeAllConnections();
  front.close();
  await t.app.close();
  await infra.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
