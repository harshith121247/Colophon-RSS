import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeClock } from '@colophon/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFetcher } from './fetcher';
import { allowFixtureServer } from './testing';

/** Says back what it was sent; /moved points elsewhere. */
let server: Server;
let base: string;
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen.push(req.url ?? '');
      if (req.url === '/moved') res.writeHead(307, { location: '/other' }).end();
      else res.end(JSON.stringify([req.method, req.headers['content-type'], body]));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.close();
});

const make = (guarded = false) =>
  createFetcher({
    clock: new FakeClock(0),
    userAgent: () => 'test',
    ...(guarded ? {} : { addressPolicy: allowFixtureServer }),
  });
const form = { code: 'a b&c', client_secret: 'é' };

describe('sending a form', () => {
  it('posts the fields, encoded', async () => {
    const res = await make().fetch({ url: `${base}/`, form });
    if (res.kind !== 'ok') throw new Error(res.kind);
    expect(JSON.parse(res.body.toString())).toEqual([
      'POST',
      'application/x-www-form-urlencoded',
      'code=a+b%26c&client_secret=%C3%A9',
    ]);
  });

  it('never carries the fields on to another address', async () => {
    const res = await make().fetch({ url: `${base}/moved`, form });
    expect(res).toMatchObject({ kind: 'error', message: 'Redirect after a form' });
    expect(seen).not.toContain('/other');
  });

  it('is guarded like every other request', async () => {
    const res = await make(true).fetch({ url: `${base}/`, form });
    expect(res).toMatchObject({ kind: 'error', errorClass: 'blocked_ssrf' });
  });
});
