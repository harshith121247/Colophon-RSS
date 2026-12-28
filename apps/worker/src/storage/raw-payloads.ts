import { gunzipSync, gzipSync } from 'node:zlib';
import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  NoSuchKey,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';

/**
 * Raw fetched bodies (hook 3) and article snapshots: kept so they can be re-processed when
 * the parser or extractor improves. Keys start with a prefix and the UTC day, so retention
 * deletes whole days without reading metadata.
 */
export interface RawPayloadStore {
  put(key: string, body: Buffer, contentType: string | null): Promise<void>;
  /** The original body, or null if it no longer exists (expired by retention). */
  get(key: string): Promise<Buffer | null>;
  /** Deletes every day folder strictly older than `cutoffDay` (YYYY-MM-DD). */
  deleteDaysBefore(cutoffDay: string): Promise<number>;
}

export const RAW_PREFIX = 'raw/';
/** Fetched article pages, kept so a better extractor can re-run without a new visit. */
export const SNAPSHOT_PREFIX = 'snapshots/';

/** `raw/2026-06-01/42/1780000000000-abcdef0123456789.gz` */
export function rawPayloadKey(feedId: number, fetchedAt: Date, bodyHash: string): string {
  const day = fetchedAt.toISOString().slice(0, 10);
  return `${RAW_PREFIX}${day}/${String(feedId)}/${String(fetchedAt.getTime())}-${bodyHash.slice(0, 16)}.gz`;
}

/** `snapshots/2026-06-01/12345-1780000000000.html.gz` */
export function snapshotKey(entryId: number, fetchedAt: Date): string {
  const day = fetchedAt.toISOString().slice(0, 10);
  return `${SNAPSHOT_PREFIX}${day}/${String(entryId)}-${String(fetchedAt.getTime())}.html.gz`;
}

/** The UTC day `days` before `now`, as YYYY-MM-DD. */
export function retentionCutoffDay(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * S3-compatible store (SeaweedFS locally). This traffic goes only to our own storage
 * endpoint, never to a user-supplied address, so it does not use the SSRF fetcher
 * (ADR 0007).
 */
export function s3RawPayloadStore(
  client: S3Client,
  bucket: string,
  prefix: string = RAW_PREFIX,
): RawPayloadStore {
  return {
    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: gzipSync(body),
          ContentType: contentType ?? 'application/octet-stream',
          ContentEncoding: 'gzip',
        }),
      );
    },
    async get(key) {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!object.Body) return null;
        return gunzipSync(Buffer.from(await object.Body.transformToByteArray()));
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async deleteDaysBefore(cutoffDay) {
      let deleted = 0;
      const days = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/' }),
      );
      for (const entry of days.CommonPrefixes ?? []) {
        const day = entry.Prefix?.slice(prefix.length, -1);
        if (!day || day >= cutoffDay) continue;
        let token: string | undefined;
        do {
          const page = await client.send(
            new ListObjectsV2Command({
              Bucket: bucket,
              Prefix: entry.Prefix,
              ContinuationToken: token,
            }),
          );
          const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
          if (keys.length > 0) {
            await client.send(
              new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }),
            );
            deleted += keys.length;
          }
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
      }
      return deleted;
    },
  };
}

/** Proxied image cache objects (written by the API) live under this prefix. */
export const IMAGE_CACHE_PREFIX = 'img/';

/**
 * Deletes objects under `prefix` last written before `cutoff`. Used for the image cache,
 * whose keys are content hashes rather than days.
 */
export async function deleteObjectsOlderThan(
  client: S3Client,
  bucket: string,
  prefix: string,
  cutoff: Date,
): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    const old = (page.Contents ?? []).flatMap((o) =>
      o.Key && o.LastModified && o.LastModified < cutoff ? [{ Key: o.Key }] : [],
    );
    if (old.length > 0) {
      await client.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: old, Quiet: true } }),
      );
      deleted += old.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

/**
 * Creates the bucket if it does not exist. Retries while storage is still starting
 * (containers start in parallel).
 */
export async function ensureBucket(
  client: S3Client,
  bucket: string,
  attempts = 10,
  waitMs = 2000,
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
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** In-memory store for tests and the feed farm. */
export function memoryRawPayloadStore(
  prefix: string = RAW_PREFIX,
): RawPayloadStore & { keys(): string[] } {
  const objects = new Map<string, Buffer>();
  return {
    put(key, body) {
      objects.set(key, gzipSync(body));
      return Promise.resolve();
    },
    get(key) {
      const stored = objects.get(key);
      return Promise.resolve(stored ? gunzipSync(stored) : null);
    },
    deleteDaysBefore(cutoffDay) {
      let deleted = 0;
      for (const key of [...objects.keys()]) {
        if (key.slice(prefix.length, prefix.length + 10) < cutoffDay) {
          objects.delete(key);
          deleted += 1;
        }
      }
      return Promise.resolve(deleted);
    },
    keys: () => [...objects.keys()].sort(),
  };
}
