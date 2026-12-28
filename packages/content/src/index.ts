/**
 * @colophon/content — turns untrusted article HTML into safe, private HTML: allowlist
 * sanitizing, tracker removal, link de-cloaking, link-graph extraction, image proxy URLs.
 */
export {
  SANITIZER_VERSION,
  countWords,
  embedSource,
  readingMinutes,
  sanitizeHtml,
  type ExtractedLink,
  type RemovalReport,
  type SanitizeOptions,
  type SanitizedHtml,
} from './sanitize';
export {
  IMAGE_PROXY_PATH,
  createImageSigner,
  isProxiedImage,
  rewriteSrcset,
  verifyImageRequest,
  type ImageProxyKey,
} from './images';
export { sniffImageType, type ImageType } from './sniff';
export { decloakOffline, needsNetworkDecloak } from './decloak';
export { isPixelSized, isTrackerImageUrl, isTrackerLinkUrl } from './trackers';
export {
  canonicalUrl,
  hostMatches,
  httpUrl,
  isTrackingParam,
  registrableDomain,
  resolveUrl,
  stripTrackingParams,
} from './urls';
