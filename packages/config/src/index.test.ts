import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  baseEnv,
  databaseEnv,
  httpEnv,
  imageProxyEnv,
  loadConfig,
  redisEnv,
  telemetryEnv,
} from './index';

const schema = baseEnv.extend(httpEnv(4000).shape).extend(databaseEnv.shape).extend(redisEnv.shape);

const valid = {
  DATABASE_URL: 'postgres://app:secret@localhost:5432/app',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadConfig', () => {
  it('parses valid env and applies defaults', () => {
    const config = loadConfig(schema, valid);
    expect(config).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      HOST: '0.0.0.0',
      PORT: 4000,
      DATABASE_URL: valid.DATABASE_URL,
    });
  });

  it('coerces numeric ports', () => {
    expect(loadConfig(schema, { ...valid, PORT: '8081' }).PORT).toBe(8081);
  });

  it('lists every missing or invalid variable', () => {
    const run = () => loadConfig(schema, { PORT: 'not-a-number', REDIS_URL: 'http://wrong' });
    expect(run).toThrow(ConfigError);
    try {
      run();
    } catch (err) {
      const problems = (err as ConfigError).problems.join('\n');
      expect(problems).toContain('DATABASE_URL');
      expect(problems).toContain('PORT');
      expect(problems).toContain('REDIS_URL');
    }
  });

  it('never echoes variable values in error messages', () => {
    const secret = 'super-secret-password-123';
    try {
      loadConfig(schema, { ...valid, DATABASE_URL: `mysql://u:${secret}@h/db` });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
    }
  });

  it('parses boolean flags from strings', () => {
    expect(loadConfig(telemetryEnv, {}).OTEL_ENABLED).toBe(false);
    expect(loadConfig(telemetryEnv, { OTEL_ENABLED: 'true' }).OTEL_ENABLED).toBe(true);
  });
});

describe('imageProxyEnv', () => {
  const secret = 'x'.repeat(40);

  it('parses one or more signing keys, first one signs', () => {
    const config = loadConfig(imageProxyEnv, {
      IMAGE_PROXY_KEYS: `k2:${secret}, k1:${'y'.repeat(32)}`,
    });
    expect(config.IMAGE_PROXY_KEYS).toEqual([
      { id: 'k2', secret },
      { id: 'k1', secret: 'y'.repeat(32) },
    ]);
    expect(config.IMAGE_CACHE_DAYS).toBe(30);
  });

  it('rejects short secrets and bad ids without echoing them', () => {
    for (const bad of ['k1:short', `K1:${secret}`, secret, '', `k1:${secret},oops`]) {
      try {
        loadConfig(imageProxyEnv, { IMAGE_PROXY_KEYS: bad });
        expect.unreachable();
      } catch (err) {
        expect((err as Error).message).toContain('IMAGE_PROXY_KEYS');
        if (bad) expect((err as Error).message).not.toContain(bad);
      }
    }
  });
});
