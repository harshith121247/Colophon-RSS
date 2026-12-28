/**
 * `GET /api/events/stream`: one server-sent-events stream per open tab (ADR 0011). Events:
 * `ready` once, then `entries` ({ feedIds }), `state` (refresh counts and lists) and
 * `import` (progress), with a comment line every 25 seconds so proxies keep it open.
 */
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../http';
import type { LiveHub } from '../live/hub';

const HEARTBEAT_MS = 25_000;

export function registerLiveRoutes(app: FastifyInstance, deps: { hub: LiveHub }) {
  // Any successful change by a signed-in reader tells their other tabs and devices.
  app.addHook('onResponse', (request, reply, done) => {
    const changed =
      request.auth &&
      request.method !== 'GET' &&
      request.method !== 'HEAD' &&
      request.url.startsWith('/api/') &&
      reply.statusCode < 400;
    if (changed && request.auth) {
      deps.hub.publish({ type: 'state', userId: request.auth.userId }).catch((err: unknown) => {
        request.log.warn({ err }, 'live update not published');
      });
    }
    done();
  });

  app.get('/api/events/stream', { config: { auth: 'user' } }, async (request, reply) => {
    const { userId } = requireAuth(request);
    reply.hijack();
    const res = reply.raw;
    // Hijacking skips onSend, so the API's usual headers (and a renewed session cookie) are
    // set here.
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) res.setHeader(name, value);
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-request-id': request.id,
    });

    // An object, so the check after `await` below reads the current value.
    const stream = { open: true };
    let disconnect: (() => void) | null = null;
    const send = (event: string, data: unknown) => {
      if (stream.open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (stream.open) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    const close = () => {
      if (!stream.open) return;
      stream.open = false;
      clearInterval(heartbeat);
      disconnect?.();
      res.end();
    };
    request.raw.on('close', close);
    disconnect = await deps.hub.connect(userId, { send, close });
    // The reader may have gone while we were registering them.
    if (!stream.open) disconnect();
    res.write('retry: 5000\n\n');
    send('ready', {});
  });
}
