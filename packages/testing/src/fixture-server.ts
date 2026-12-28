import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Local HTTP server that imitates real feed hosts, so fetcher and ingestion tests never
 * touch the internet.
 *
 * Routes:
 * - `GET /feeds/basic.xml`        RSS 2.0 with ETag + Last-Modified; honors conditional GET (304)
 * - `GET /redirect/:code?to=url`  301/302/307/308 redirect to `to` (default /feeds/basic.xml)
 * - `GET /loop`                   redirects to itself
 * - `GET /status/:code?retry-after=v` empty response with that status (+ Retry-After)
 * - `GET /no-validators`          the basic feed without ETag/Last-Modified
 * - `GET /cache?max-age=n`        the basic feed with Cache-Control: max-age
 * - `GET /encoded/:enc`           the basic feed compressed with gzip, deflate, or br
 * - `GET /bomb?mb=n`              n MB of zeros, gzip-compressed (a decompression bomb)
 * - `GET /bad-encoding`           claims gzip but sends garbage
 * - `GET /large?bytes=n`          an n-byte body
 * - `GET /slow/headers?ms=n`      waits n ms before answering
 * - `GET /slow/body?ms=n`         sends part of the body, then stalls n ms
 * - `GET /truncated`              promises 1000 bytes, sends 10, then drops the connection
 * - `GET /echo/accept`            the request's Accept header, as text
 * - `GET /pages/:name`            an article page from fixtures/articles/:name.html
 * - `GET /images/photo.jpg|.png`  tiny valid images
 * - `GET /images/drawing.svg`     an SVG with a script in it
 * - `GET /images/fake.jpg`        HTML served as image/jpeg
 * - `GET /images/big.jpg?bytes=n` a JPEG header padded to n bytes
 */

export const BASIC_FEED_LAST_MODIFIED = 'Wed, 01 Jan 2026 00:00:00 GMT';

export const BASIC_FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Fixture Feed</title>
    <link>https://fixture.example/</link>
    <description>Deterministic feed for tests</description>
    <item>
      <title>First post</title>
      <link>https://fixture.example/posts/1</link>
      <guid isPermaLink="false">fixture-1</guid>
      <pubDate>Wed, 01 Jan 2026 00:00:00 GMT</pubDate>
      <description>Hello from the fixture server.</description>
    </item>
  </channel>
</rss>
`;

export const BASIC_FEED_ETAG = `"${createHash('sha256').update(BASIC_FEED_XML).digest('hex').slice(0, 16)}"`;

const REDIRECT_CODES = new Set([301, 302, 307, 308]);

const FEED_TYPE = 'application/rss+xml; charset=utf-8';
const ENCODERS: Record<string, (b: Buffer) => Buffer> = {
  gzip: (b) => gzipSync(b),
  deflate: (b) => deflateSync(b),
  br: (b) => brotliCompressSync(b),
};
const bombs = new Map<number, Buffer>();

/** Smallest well-formed JPEG and PNG headers: enough for type sniffing. */
export const FIXTURE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
export const FIXTURE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const ARTICLES = new URL('../../../fixtures/articles/', import.meta.url);

function intParam(url: URL, name: string, fallback: number): number {
  const value = Number(url.searchParams.get(name));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://fixture.local');
  const path = url.pathname;

  if (path === '/loop') {
    res.writeHead(301, { location: '/loop' }).end();
    return;
  }
  if (path === '/no-validators') {
    res.writeHead(200, { 'content-type': FEED_TYPE }).end(BASIC_FEED_XML);
    return;
  }
  if (path === '/cache') {
    const maxAge = intParam(url, 'max-age', 600);
    res
      .writeHead(200, {
        'content-type': FEED_TYPE,
        'cache-control': `public, max-age=${String(maxAge)}`,
      })
      .end(BASIC_FEED_XML);
    return;
  }
  const encoded = /^\/encoded\/(gzip|deflate|br)$/.exec(path);
  if (encoded?.[1]) {
    const encode = ENCODERS[encoded[1]];
    if (encode) {
      res
        .writeHead(200, { 'content-type': FEED_TYPE, 'content-encoding': encoded[1] })
        .end(encode(Buffer.from(BASIC_FEED_XML)));
      return;
    }
  }
  if (path === '/bomb') {
    const mb = Math.min(intParam(url, 'mb', 20), 200);
    let bomb = bombs.get(mb);
    if (!bomb) {
      bomb = gzipSync(Buffer.alloc(mb * 1024 * 1024));
      bombs.set(mb, bomb);
    }
    res.writeHead(200, { 'content-type': FEED_TYPE, 'content-encoding': 'gzip' }).end(bomb);
    return;
  }
  if (path === '/bad-encoding') {
    res
      .writeHead(200, { 'content-type': FEED_TYPE, 'content-encoding': 'gzip' })
      .end(Buffer.from('this is definitely not gzip data'));
    return;
  }
  if (path === '/large') {
    const bytes = Math.min(intParam(url, 'bytes', 1024), 64 * 1024 * 1024);
    res.writeHead(200, { 'content-type': FEED_TYPE, 'content-length': String(bytes) });
    res.end(Buffer.alloc(bytes, 0x61));
    return;
  }
  if (path === '/slow/headers') {
    setTimeout(
      () => {
        if (!res.destroyed) res.writeHead(200, { 'content-type': FEED_TYPE }).end(BASIC_FEED_XML);
      },
      intParam(url, 'ms', 1000),
    );
    return;
  }
  if (path === '/slow/body') {
    res.writeHead(200, { 'content-type': FEED_TYPE });
    res.write(BASIC_FEED_XML.slice(0, 40));
    setTimeout(
      () => {
        if (!res.destroyed) res.end(BASIC_FEED_XML.slice(40));
      },
      intParam(url, 'ms', 1000),
    );
    return;
  }
  if (path === '/truncated') {
    res.writeHead(200, { 'content-type': FEED_TYPE, 'content-length': '1000' });
    res.write('0123456789', () => {
      res.socket?.destroy();
    });
    return;
  }

  if (path === '/echo/accept') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end(req.headers.accept ?? '');
    return;
  }
  const page = /^\/pages\/([a-z-]+)$/.exec(path);
  if (page?.[1]) {
    try {
      const html = readFileSync(new URL(`${page[1]}.html`, ARTICLES));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  if (path === '/images/photo.jpg') {
    res.writeHead(200, { 'content-type': 'image/jpeg' }).end(FIXTURE_JPEG);
    return;
  }
  if (path === '/images/photo.png') {
    // Deliberately mislabelled: the proxy must trust the bytes, not the header.
    res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(FIXTURE_PNG);
    return;
  }
  if (path === '/images/drawing.svg') {
    res
      .writeHead(200, { 'content-type': 'image/svg+xml' })
      .end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    return;
  }
  if (path === '/images/fake.jpg') {
    res
      .writeHead(200, { 'content-type': 'image/jpeg' })
      .end('<html><script>alert(1)</script></html>');
    return;
  }
  if (path === '/images/big.jpg') {
    const bytes = Math.min(intParam(url, 'bytes', 1024), 64 * 1024 * 1024);
    const body = Buffer.alloc(Math.max(bytes, FIXTURE_JPEG.length));
    FIXTURE_JPEG.copy(body);
    res.writeHead(200, { 'content-type': 'image/jpeg' }).end(body);
    return;
  }

  if (path === '/feeds/basic.xml') {
    const notModified =
      req.headers['if-none-match'] === BASIC_FEED_ETAG ||
      req.headers['if-modified-since'] === BASIC_FEED_LAST_MODIFIED;
    const headers = { etag: BASIC_FEED_ETAG, 'last-modified': BASIC_FEED_LAST_MODIFIED };
    if (notModified) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, { ...headers, 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(BASIC_FEED_XML);
    return;
  }

  const redirect = /^\/redirect\/(\d{3})$/.exec(path);
  if (redirect) {
    const code = Number(redirect[1]);
    if (REDIRECT_CODES.has(code)) {
      res.writeHead(code, { location: url.searchParams.get('to') ?? '/feeds/basic.xml' }).end();
      return;
    }
  }

  const status = /^\/status\/(\d{3})$/.exec(path);
  if (status) {
    const code = Number(status[1]);
    if (code >= 200 && code <= 599) {
      const retryAfter = url.searchParams.get('retry-after');
      res.writeHead(code, retryAfter ? { 'retry-after': retryAfter } : {}).end();
      return;
    }
  }

  res.writeHead(404, { 'content-type': 'text/plain' }).end('fixture route not found');
}

export interface FixtureServer {
  /** Base URL, e.g. http://127.0.0.1:54321 */
  url: string;
  close(): Promise<void>;
}

/** Starts the fixture server on 127.0.0.1 (port 0 = random free port). */
export async function startFixtureServer(port = 0): Promise<FixtureServer> {
  const server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // Slow-route tests leave connections open on purpose; don't wait for them.
        server.closeAllConnections();
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
