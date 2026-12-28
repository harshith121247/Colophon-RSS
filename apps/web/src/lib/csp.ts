/** Where article embeds may come from: the same privacy-mode players the sanitizer allows. */
export const EMBED_ORIGINS = ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'];

export interface CspOptions {
  /** Fresh per request; lets Next.js's own inline scripts run. */
  nonce: string;
  /** React needs `eval` for its development tooling only. */
  development: boolean;
  /** Ask browsers to upgrade http subresources; only meaningful when served over HTTPS. */
  https: boolean;
}

/**
 * The app's Content Security Policy (CLAUDE.md §5). Images come only from our own origin
 * (article images go through the signed proxy), frames only from the embed players, and
 * nothing may embed the app.
 */
export function buildCsp({ nonce, development, https }: CspOptions): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'none'",
    `frame-src ${EMBED_ORIGINS.join(' ')}`,
    // Our own service worker (offline reading) and install details, nothing else.
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}
