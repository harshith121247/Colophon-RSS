import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { ImageType } from '@colophon/content';

/** A proxied image as stored: its bytes, its verified type, and when it was fetched. */
export interface CachedImage {
  body: Buffer;
  type: ImageType;
  fetchedAtMs: number;
}

export interface ImageCache {
  get(key: string): Promise<CachedImage | null>;
  put(key: string, image: CachedImage): Promise<void>;
}

/** Cache keys live under `img/`; the worker's retention job prunes old ones. */
export const IMAGE_CACHE_PREFIX = 'img/';

/**
 * S3-compatible cache (our own storage, not a user-supplied address, so not through the
 * SSRF fetcher; ADR 0007).
 */
export function s3ImageCache(client: S3Client, bucket: string): ImageCache {
  return {
    async get(key) {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const fetchedAtMs = Number(object.Metadata?.['fetched-at']);
        const type = object.ContentType as ImageType | undefined;
        if (!object.Body || !type || !Number.isFinite(fetchedAtMs)) return null;
        return { body: Buffer.from(await object.Body.transformToByteArray()), type, fetchedAtMs };
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async put(key, image) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: image.body,
          ContentType: image.type,
          Metadata: { 'fetched-at': String(image.fetchedAtMs) },
        }),
      );
    },
  };
}

/** In-memory cache for tests. */
export function memoryImageCache(): ImageCache & { size(): number } {
  const items = new Map<string, CachedImage>();
  return {
    get: (key) => Promise.resolve(items.get(key) ?? null),
    put: (key, image) => {
      items.set(key, image);
      return Promise.resolve();
    },
    size: () => items.size,
  };
}

/**
 * Creates the bucket if it does not exist, retrying while storage starts. (The worker has the
 * same helper; services start in any order, so each makes sure for itself.)
 */
export async function ensureImageBucket(
  client: S3Client,
  bucket: string,
  attempts = 10,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      return;
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
        return;
      }
      if (attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}
