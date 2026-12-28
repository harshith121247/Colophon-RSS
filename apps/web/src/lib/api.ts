import type { Profile, UpdateProfileRequest } from '@colophon/contracts';

/** What arrives over the wire: dates are ISO text. */
export type Wire<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

/** A request the server refused, or that never reached it (`status` 0). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** For support: matches the server's log. */
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

interface ErrorBody {
  error: { code: string; message: string; requestId?: string };
}

const isErrorBody = (value: unknown): value is ErrorBody => {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value;
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  );
};

/** Talks to our own API: JSON in, JSON out, and every failure an {@link ApiError}. */
export async function api<T = void>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: `/api/${string}`,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      ...(body === undefined
        ? {}
        : body instanceof Blob
          ? { headers: { 'content-type': 'text/x-opml' }, body }
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'offline', 'We can’t reach Colophon. Check your internet connection.');
  }
  const text = await response.text();
  let data: unknown;
  try {
    data = text === '' ? undefined : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    if (isErrorBody(data)) {
      // Input problems arrive as "field: message"; the form already shows which field.
      const message = data.error.message.replace(/^[a-z]\w*(?:\.\w+)*: /, '');
      throw new ApiError(response.status, data.error.code, message, data.error.requestId ?? null);
    }
    throw new ApiError(
      response.status,
      'unknown',
      'Something went wrong on our side. Please try again.',
    );
  }
  return data as T;
}

export type Me = Wire<Profile>;
export const getMe = () => api<Me>('GET', '/api/me');
export const updateMe = (change: UpdateProfileRequest) => api<Me>('PATCH', '/api/me', change);
