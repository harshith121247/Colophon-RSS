import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpUrl } from './urls';

/** One signing key. Several may be valid at once so keys can be rotated (ADR 0010). */
export interface ImageProxyKey {
  id: string;
  secret: string;
}

/** Path prefix of the image proxy route, served on the app's own origin. */
export const IMAGE_PROXY_PATH = '/api/img';

const KEY_ID = /^[a-z0-9]{1,16}$/;

function sign(secret: string, encodedUrl: string): string {
  return createHmac('sha256', secret).update(encodedUrl).digest('base64url');
}

/**
 * Rewrites remote image URLs to the signed proxy, so readers' browsers never contact the
 * image's site. Signed with the first key; returns null for anything that isn't http(s).
 */
export function createImageSigner(keys: readonly ImageProxyKey[]): (raw: string) => string | null {
  const key = keys[0];
  if (!key || !KEY_ID.test(key.id) || key.secret.length < 32) {
    throw new Error('Image proxy needs a key with a short lowercase id and a 32+ character secret');
  }
  return (raw) => {
    const url = httpUrl(raw);
    if (!url) return null;
    const encoded = Buffer.from(url.href).toString('base64url');
    return `${IMAGE_PROXY_PATH}/${key.id}/${sign(key.secret, encoded)}/${encoded}`;
  };
}

/** True when a URL already points at our proxy (so re-sanitizing doesn't wrap it twice). */
export function isProxiedImage(src: string): boolean {
  return PROXIED.test(src);
}

const PROXIED = /^\/api\/img\/[a-z0-9]{1,16}\/[\w-]{43}\/[\w-]+$/;

/**
 * Checks a proxy request and returns the original image URL, or null when the signature is
 * wrong, the key is unknown (retired), or the URL isn't http(s).
 */
export function verifyImageRequest(
  keys: readonly ImageProxyKey[],
  keyId: string,
  signature: string,
  encodedUrl: string,
): string | null {
  const key = keys.find((k) => k.id === keyId);
  if (!key || encodedUrl.length > 8192) return null;
  const expected = Buffer.from(sign(key.secret, encodedUrl));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const url = httpUrl(Buffer.from(encodedUrl, 'base64url').toString('utf8'));
  return url ? url.href : null;
}

/** Splits a `srcset` into candidates, rewrites each URL, and drops the ones that fail. */
export function rewriteSrcset(srcset: string, rewrite: (url: string) => string | null): string {
  return srcset
    .split(/,\s+/)
    .map((candidate) => {
      const [url, ...descriptor] = candidate.trim().split(/\s+/);
      const next = url ? rewrite(url) : null;
      return next ? [next, ...descriptor].join(' ') : null;
    })
    .filter((c): c is string => c !== null)
    .join(', ');
}
