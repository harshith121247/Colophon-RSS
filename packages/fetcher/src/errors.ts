/**
 * Why a fetch failed. The scheduler decides backoff and feed health from this, so classes
 * describe the cause, not the symptom.
 */
export type FetchErrorClass =
  /** The host name does not resolve. */
  | 'dns'
  /** Connect, read, or total deadline exceeded. */
  | 'timeout'
  /** Certificate or TLS handshake problem. */
  | 'tls'
  /** Connection refused or reset; the server is unreachable. */
  | 'network'
  | 'http_4xx'
  | 'http_5xx'
  /** 429 (or a server asking us to slow down). */
  | 'rate_limited'
  /** The response could not be decoded (bad compression, broken HTTP). */
  | 'parse'
  /** Body or decompressed body over the size cap. */
  | 'too_large'
  /** The address (or a redirect target) is not on the public internet. */
  | 'blocked_ssrf'
  /** Not an http(s) URL, has credentials, or too many/looping redirects. */
  | 'invalid_url';

/** Internal: carries a classification through stream and socket error paths. */
export class ClassifiedError extends Error {
  constructor(
    readonly errorClass: FetchErrorClass,
    message: string,
  ) {
    super(message);
    this.name = 'ClassifiedError';
  }
}

const TLS_CODES =
  /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO|SELF_SIGNED|DEPTH_ZERO|EPROTO$|HOSTNAME_MISMATCH)/;

/** Maps a Node error to a fetch error class. */
export function classifyError(err: unknown): FetchErrorClass {
  if (err instanceof ClassifiedError) return err.errorClass;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string') {
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') return 'dns';
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
    if (TLS_CODES.test(code)) return 'tls';
    if (code.startsWith('Z_') || code === 'ERR_ZLIB_BINDING_CLOSED') return 'parse';
    if (code === 'HPE_INVALID_CONSTANT' || code.startsWith('HPE_')) return 'parse';
  }
  return 'network';
}
