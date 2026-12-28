import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from './api';
import { api, isSignedOut } from './api';

const answer = (status: number, body: string) =>
  vi.stubGlobal('fetch', () =>
    Promise.resolve(new Response(body === '' ? null : body, { status })),
  );
const failure = async () => {
  try {
    await api('GET', '/api/me');
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected a failure');
};

describe('api', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the data, or nothing for an empty answer', async () => {
    answer(200, '{"id":"1"}');
    await expect(api('GET', '/api/me')).resolves.toEqual({ id: '1' });
    answer(204, '');
    await expect(api('POST', '/api/auth/logout')).resolves.toBeUndefined();
  });

  it('passes on the server’s message and request id, without the field name', async () => {
    answer(
      400,
      '{"error":{"code":"invalid","message":"email: Enter a valid email address.","requestId":"r1"}}',
    );
    expect(await failure()).toMatchObject({
      status: 400,
      code: 'invalid',
      message: 'Enter a valid email address.',
      requestId: 'r1',
    });
  });

  it('keeps an ordinary message that contains a colon', async () => {
    answer(401, '{"error":{"code":"unauthorized","message":"Please sign in: it is time."}}');
    const error = await failure();
    expect(error.message).toBe('Please sign in: it is time.');
    expect(isSignedOut(error)).toBe(true);
  });

  it.each(['<html>Bad gateway</html>', '', '{"error":"odd"}'])(
    'never shows an unexpected answer (%j)',
    async (body) => {
      answer(502, body);
      expect((await failure()).message).toBe('Something went wrong on our side. Please try again.');
    },
  );

  it('explains a lost connection', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    expect(await failure()).toMatchObject({ status: 0, code: 'offline' });
  });
});
