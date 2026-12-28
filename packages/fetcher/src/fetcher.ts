import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Clock } from '@colophon/contracts';
import { ClassifiedError, classifyError, type FetchErrorClass } from './errors';
import { publicAddressesOnly, type AddressPolicy } from './ip-policy';
import { parseCacheMaxAge, parseRetryAfter } from './headers';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolves a host name to addresses. Injectable so tests never use real DNS. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface FetchLimits {
  /** Cap on both the bytes received and the decompressed body. */
  maxBodyBytes: number;
  maxRedirects: number;
  connectTimeoutMs: number;
  /** Longest silence while waiting for headers or body bytes. */
  readTimeoutMs: number;
  /** Hard cap on the whole fetch, redirects included. */
  totalTimeoutMs: number;
}

export const DEFAULT_LIMITS: FetchLimits = {
  maxBodyBytes: 5 * 1024 * 1024,
  maxRedirects: 5,
  connectTimeoutMs: 10_000,
  readTimeoutMs: 15_000,
  totalTimeoutMs: 30_000,
};

export interface FetcherOptions {
  clock: Clock;
  /** Identifies us to site owners, e.g. from `buildUserAgent`. */
  userAgent: (subscriberCount: number) => string;
  limits?: Partial<FetchLimits>;
  /** Defaults to public addresses only. Tests use `@colophon/fetcher/testing`. */
  addressPolicy?: AddressPolicy;
  resolver?: Resolver;
}

export interface FetchRequest {
  url: string;
  etag?: string | null;
  lastModified?: string | null;
  /** SHA-256 of the last body; an identical body counts as not modified. */
  previousBodyHash?: string | null;
  subscriberCount?: number;
  /** Accept header; defaults to feed types. Pages and images ask for their own. */
  accept?: string;
  /**
   * A smaller body cap for this request (link lookups, images). Never raises the fetcher's
   * own limit: the smaller of the two applies.
   */
  maxBodyBytes?: number;
  /**
   * Sends these fields as a form (POST) instead of asking for a page. A redirect is then an
   * error: a form may carry a secret, which must not travel on to another address.
   */
  form?: Record<string, string>;
}

export interface RedirectHop {
  from: string;
  to: string;
  status: number;
}

interface Common {
  /** The URL actually answered, after redirects. */
  finalUrl: string;
  redirects: RedirectHop[];
  durationMs: number;
}

/** Freshness hints from the server (lower bounds for the next fetch). */
export interface ServerHints {
  cacheMaxAgeMs: number | null;
  retryAfterMs: number | null;
}

export type FetchResult =
  | (Common & {
      kind: 'ok';
      status: number;
      body: Buffer;
      bodyHash: string;
      contentType: string | null;
      etag: string | null;
      lastModified: string | null;
      hints: ServerHints;
    })
  | (Common & {
      kind: 'not_modified';
      status: number;
      /** `http_304`: the server said so; `same_body`: the body hash did not change. */
      reason: 'http_304' | 'same_body';
      etag: string | null;
      lastModified: string | null;
      hints: ServerHints;
    })
  | (Common & {
      kind: 'error';
      errorClass: FetchErrorClass;
      message: string;
      status: number | null;
      hints: ServerHints;
    });

export interface Fetcher {
  /** Never throws: every failure is a classified `error` result. */
  fetch(request: FetchRequest): Promise<FetchResult>;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const ACCEPT =
  'application/rss+xml, application/atom+xml, application/feed+json, application/json;q=0.9, ' +
  'application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.5, */*;q=0.1';

const defaultResolver: Resolver = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, order: 'verbatim' });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

/**
 * The only way Colophon talks to the outside world (CLAUDE.md §5). Every hop is checked:
 * the URL must be http(s) without credentials, every address the host resolves to must
 * pass the policy, and the connection is pinned to the address that was checked, so a DNS
 * answer cannot change between the check and the connect (DNS rebinding).
 */
export function createFetcher(options: FetcherOptions): Fetcher {
  const limits: FetchLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const policy = options.addressPolicy ?? publicAddressesOnly;
  const resolve = options.resolver ?? defaultResolver;
  const { clock } = options;

  async function pinAddress(url: URL): Promise<ResolvedAddress> {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const literal = isIP(host);
    const candidates: ResolvedAddress[] = literal
      ? [{ address: host, family: literal === 6 ? 6 : 4 }]
      : await resolve(host);
    const [first] = candidates;
    if (!first) throw new ClassifiedError('dns', `No addresses for ${host}`);
    // Refuse if any answer is internal: a mixed answer is a classic rebinding trick.
    const refused = candidates.find((c) => !policy(c.address));
    if (refused)
      throw new ClassifiedError('blocked_ssrf', `${host} resolves to a non-public address`);
    return first;
  }

  /** Why we cut a connection ourselves; Node reports such cuts only as "aborted". */
  interface HopState {
    cutReason?: ClassifiedError;
  }

  function send(
    url: URL,
    pinned: ResolvedAddress,
    headers: Record<string, string>,
    signal: AbortSignal,
    state: HopState,
    payload?: string,
  ): Promise<IncomingMessage> {
    const isHttps = url.protocol === 'https:';
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const lookup: LookupFunction = (_hostname, opts, callback) => {
      if (opts.all) callback(null, [pinned]);
      else callback(null, pinned.address, pinned.family);
    };
    return new Promise((resolvePromise, reject) => {
      const req = (isHttps ? https : http).request({
        protocol: url.protocol,
        hostname: host,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: payload === undefined ? 'GET' : 'POST',
        headers,
        lookup,
        agent: false,
        signal,
        ...(isHttps && !isIP(host) ? { servername: host } : {}),
      });
      req.on('socket', (socket) => {
        const timer = setTimeout(() => {
          state.cutReason = new ClassifiedError('timeout', 'Connection timed out');
          req.destroy(state.cutReason);
        }, limits.connectTimeoutMs);
        socket.once(isHttps ? 'secureConnect' : 'connect', () => {
          clearTimeout(timer);
        });
        socket.once('close', () => {
          clearTimeout(timer);
        });
      });
      // Applies to the socket for the whole exchange, body included.
      req.setTimeout(limits.readTimeoutMs, () => {
        state.cutReason = new ClassifiedError('timeout', 'Server stopped responding');
        req.destroy(state.cutReason);
      });
      req.once('response', resolvePromise);
      req.once('error', reject);
      req.end(payload);
    });
  }

  function readBody(res: IncomingMessage, state: HopState, requestMax?: number): Promise<Buffer> {
    const max = Math.min(limits.maxBodyBytes, requestMax ?? Number.POSITIVE_INFINITY);
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) {
      res.destroy();
      return Promise.reject(new ClassifiedError('too_large', `Body is ${String(declared)} bytes`));
    }
    const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
    let decoder: Transform | undefined;
    let output: Readable = res;
    if (encoding === 'gzip' || encoding === 'x-gzip') decoder = createGunzip();
    else if (encoding === 'deflate') decoder = createInflate();
    else if (encoding === 'br') decoder = createBrotliDecompress();
    else if (encoding !== 'identity' && encoding !== '') {
      res.destroy();
      return Promise.reject(new ClassifiedError('parse', `Unsupported encoding ${encoding}`));
    }

    return new Promise((resolvePromise, reject) => {
      let received = 0;
      let decoded = 0;
      const chunks: Buffer[] = [];
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        res.destroy();
        decoder?.destroy();
        const cause = state.cutReason ?? err;
        reject(
          cause instanceof ClassifiedError
            ? cause
            : new ClassifiedError(
                classifyError(cause),
                cause instanceof Error ? cause.message : 'Body read failed',
              ),
        );
      };
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > max)
          fail(new ClassifiedError('too_large', 'Response body over the size cap'));
      });
      res.once('error', fail);
      if (decoder) {
        decoder.once('error', fail);
        res.pipe(decoder);
        output = decoder;
      }
      output.on('data', (chunk: Buffer) => {
        decoded += chunk.length;
        // Caps the decompressed size too, so a tiny compressed bomb cannot exhaust memory.
        if (decoded > max)
          fail(new ClassifiedError('too_large', 'Decompressed body over the size cap'));
        else chunks.push(chunk);
      });
      output.once('end', () => {
        if (settled) return;
        settled = true;
        resolvePromise(Buffer.concat(chunks));
      });
      // A premature close normally arrives as 'error' with the real cause (our timeout,
      // a reset). Check after it has had its chance, so we never mask that cause.
      res.once('close', () => {
        setImmediate(() => {
          if (!res.complete) fail(new ClassifiedError('network', 'Connection closed mid-body'));
        });
      });
    });
  }

  function hintsFrom(res: IncomingMessage | null): ServerHints {
    if (!res) return { cacheMaxAgeMs: null, retryAfterMs: null };
    const now = clock.nowMs();
    return {
      cacheMaxAgeMs: parseCacheMaxAge(res.headers['cache-control'], res.headers.expires, now),
      retryAfterMs: parseRetryAfter(res.headers['retry-after'], now),
    };
  }

  return {
    async fetch(request) {
      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      const redirects: RedirectHop[] = [];
      const controller = new AbortController();
      const deadline = setTimeout(() => {
        controller.abort(new ClassifiedError('timeout', 'Fetch took too long'));
      }, limits.totalTimeoutMs);
      let current = request.url;
      let lastResponse: IncomingMessage | null = null;

      const error = (errorClass: FetchErrorClass, message: string): FetchResult => ({
        kind: 'error',
        errorClass,
        message,
        status: lastResponse?.statusCode ?? null,
        hints: hintsFrom(lastResponse),
        finalUrl: current,
        redirects,
        durationMs: elapsed(),
      });

      try {
        const seen = new Set<string>();
        for (;;) {
          const url = parseUrl(current);
          seen.add(url.href);
          const pinned = await pinAddress(url);
          const headers: Record<string, string> = {
            'user-agent': options.userAgent(request.subscriberCount ?? 0),
            accept: request.accept ?? ACCEPT,
            'accept-encoding': 'gzip, deflate, br',
          };
          // Validators belong to the original URL; never send them to a redirect target.
          if (redirects.length === 0) {
            if (request.etag) headers['if-none-match'] = request.etag;
            if (request.lastModified) headers['if-modified-since'] = request.lastModified;
          }
          const payload = request.form && new URLSearchParams(request.form).toString();
          if (payload !== undefined) {
            headers['content-type'] = 'application/x-www-form-urlencoded';
            headers['content-length'] = String(Buffer.byteLength(payload));
          }
          const hop: HopState = {};
          const res = await send(url, pinned, headers, controller.signal, hop, payload);
          lastResponse = res;
          const status = res.statusCode ?? 0;

          const location = res.headers.location;
          if (REDIRECT_STATUSES.has(status) && location) {
            res.resume();
            if (payload !== undefined) return error('invalid_url', 'Redirect after a form');
            let next: URL;
            try {
              next = new URL(location, url);
            } catch {
              return error('invalid_url', 'Redirect to an invalid URL');
            }
            redirects.push({ from: url.href, to: next.href, status });
            current = next.href;
            if (redirects.length > limits.maxRedirects)
              return error('invalid_url', 'Too many redirects');
            if (seen.has(next.href)) return error('invalid_url', 'Redirect loop');
            continue;
          }

          const etag = header(res, 'etag');
          const lastModified = header(res, 'last-modified');
          const common = { finalUrl: url.href, redirects, status, etag, lastModified };

          if (status === 304) {
            res.resume();
            return {
              ...common,
              kind: 'not_modified',
              reason: 'http_304',
              hints: hintsFrom(res),
              durationMs: elapsed(),
            };
          }
          if (status === 429) {
            res.resume();
            return error('rate_limited', 'Server asked us to slow down (429)');
          }
          if (status >= 500) {
            res.resume();
            return error('http_5xx', `Server error ${String(status)}`);
          }
          if (status >= 400) {
            res.resume();
            return error('http_4xx', `HTTP ${String(status)}`);
          }
          if (status < 200 || status >= 300) {
            res.resume();
            return error('parse', `Unexpected status ${String(status)}`);
          }

          const body = await readBody(res, hop, request.maxBodyBytes);
          const bodyHash = createHash('sha256').update(body).digest('hex');
          if (request.previousBodyHash && request.previousBodyHash === bodyHash) {
            return {
              ...common,
              kind: 'not_modified',
              reason: 'same_body',
              hints: hintsFrom(res),
              durationMs: elapsed(),
            };
          }
          return {
            ...common,
            kind: 'ok',
            body,
            bodyHash,
            contentType: header(res, 'content-type'),
            hints: hintsFrom(res),
            durationMs: elapsed(),
          };
        }
      } catch (err) {
        const reason: unknown = controller.signal.aborted ? controller.signal.reason : err;
        const errorClass = classifyError(reason);
        const message = reason instanceof Error ? reason.message : 'Fetch failed';
        return error(errorClass, message);
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}

function header(res: IncomingMessage, name: string): string | null {
  const value = res.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function parseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClassifiedError('invalid_url', 'Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ClassifiedError('invalid_url', `Unsupported scheme ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new ClassifiedError('invalid_url', 'URLs with credentials are not allowed');
  }
  if (!url.hostname) throw new ClassifiedError('invalid_url', 'URL has no host');
  return url;
}
