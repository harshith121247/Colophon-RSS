import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, createMetricsRegistry, startOpsServer, startTracing } from './index';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      cb();
    },
  });
  return { lines, stream };
}

describe('createLogger', () => {
  it('writes JSON with the service name', () => {
    const { lines, stream } = capture();
    createLogger({ service: 'test' }, stream).info({ feedId: 42 }, 'hello');
    expect(lines[0]).toMatchObject({ service: 'test', feedId: 42, msg: 'hello' });
  });

  it('redacts secrets, auth headers, and cookies', () => {
    const { lines, stream } = capture();
    createLogger({ service: 'test' }, stream).info(
      {
        password: 'hunter2',
        user: { token: 'tok_abc' },
        req: { headers: { authorization: 'Bearer xyz', cookie: 'sid=1' } },
      },
      'sensitive',
    );
    const out = JSON.stringify(lines[0]);
    for (const secret of ['hunter2', 'tok_abc', 'Bearer xyz', 'sid=1']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[redacted]');
  });
});

describe('createMetricsRegistry', () => {
  it('exposes default metrics labelled with the service', async () => {
    const text = await createMetricsRegistry('test-svc').metrics();
    expect(text).toContain('process_cpu_user_seconds_total');
    expect(text).toContain('service="test-svc"');
  });
});

describe('startTracing', () => {
  it('is a no-op when disabled', async () => {
    const tracing = startTracing({ enabled: false, serviceName: 'test' });
    expect(tracing.enabled).toBe(false);
    await expect(tracing.shutdown()).resolves.toBeUndefined();
  });
});

describe('startOpsServer', () => {
  it('serves /health and /metrics and 404s everything else', async () => {
    const registry = createMetricsRegistry('ops-test');
    const logger = createLogger({ service: 'ops-test', level: 'silent' });
    const server = await startOpsServer({ port: 0, host: '127.0.0.1', registry, logger });
    try {
      const base = `http://127.0.0.1:${String(server.port)}`;
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ status: 'ok' });

      const metrics = await fetch(`${base}/metrics`);
      expect(metrics.status).toBe(200);
      expect(await metrics.text()).toContain('service="ops-test"');

      expect((await fetch(`${base}/nope`)).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('answers 503 until ready', async () => {
    let ready = false;
    const server = await startOpsServer({
      port: 0,
      host: '127.0.0.1',
      registry: createMetricsRegistry('ops-test'),
      logger: createLogger({ service: 'ops-test', level: 'silent' }),
      isReady: () => ready,
    });
    try {
      const url = `http://127.0.0.1:${String(server.port)}/health`;
      expect((await fetch(url)).status).toBe(503);
      ready = true;
      expect((await fetch(url)).status).toBe(200);
    } finally {
      await server.close();
    }
  });
});
