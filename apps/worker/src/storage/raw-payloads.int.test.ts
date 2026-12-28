import { gunzipSync } from 'node:zlib';
import {
  DeleteBucketCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  describeIntegration,
  startTestObjectStorage,
  type TestObjectStorage,
} from '@colophon/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  SNAPSHOT_PREFIX,
  deleteObjectsOlderThan,
  ensureBucket,
  rawPayloadKey,
  s3RawPayloadStore,
  snapshotKey,
} from './raw-payloads';

describeIntegration('S3 raw payload store', () => {
  let s3: TestObjectStorage | undefined;
  let client: S3Client | undefined;

  beforeAll(async () => {
    s3 = await startTestObjectStorage();
    const created = new S3Client({
      endpoint: s3.endpoint,
      region: s3.region,
      forcePathStyle: true,
      credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    });
    client = created;
    await ensureBucket(created, s3.bucket);
    await ensureBucket(created, s3.bucket); // idempotent
  }, 120_000);

  afterAll(async () => {
    // Remove this run's bucket so a long-lived local SeaweedFS does not fill up.
    if (client && s3) {
      await deleteObjectsOlderThan(client, s3.bucket, '', new Date('9999-12-31'));
      await client.send(new DeleteBucketCommand({ Bucket: s3.bucket })).catch(() => undefined);
    }
    client?.destroy();
    await s3?.stop();
  });

  const listKeys = async () =>
    ((await client!.send(new ListObjectsV2Command({ Bucket: s3!.bucket }))).Contents ?? [])
      .map((o) => o.Key)
      .sort();

  // A fresh SeaweedFS allocates storage volumes on its first write: slow on a cold CI runner.
  it('stores bodies gzipped under day folders and prunes whole old days', async () => {
    const store = s3RawPayloadStore(client!, s3!.bucket);
    const body = Buffer.from('<rss>hello</rss>');
    const keys = [
      rawPayloadKey(1, new Date('2026-04-30T23:59:59Z'), 'a'.repeat(64)),
      rawPayloadKey(2, new Date('2026-05-01T00:00:00Z'), 'b'.repeat(64)),
      rawPayloadKey(1, new Date('2026-06-01T12:00:00Z'), 'c'.repeat(64)),
    ];
    for (const key of keys) await store.put(key, body, 'application/rss+xml');

    const object = await client!.send(new GetObjectCommand({ Bucket: s3!.bucket, Key: keys[2] }));
    const stored = Buffer.from(await object.Body!.transformToByteArray());
    expect(gunzipSync(stored).toString()).toBe('<rss>hello</rss>');
    expect(object.ContentType).toBe('application/rss+xml');

    expect((await store.get(keys[2] ?? ''))?.toString()).toBe('<rss>hello</rss>');
    expect(await store.get('raw/missing.gz')).toBeNull();

    expect(await store.deleteDaysBefore('2026-05-01')).toBe(1);
    expect(await listKeys()).toEqual([keys[1], keys[2]]);
  }, 30_000);

  it('keeps snapshots under their own prefix, pruned by day like raw payloads', async () => {
    const raw = s3RawPayloadStore(client!, s3!.bucket);
    const snapshots = s3RawPayloadStore(client!, s3!.bucket, SNAPSHOT_PREFIX);
    const key = snapshotKey(42, new Date('2026-03-01T10:00:00Z'));
    expect(key).toMatch(/^snapshots\/2026-03-01\/42-\d+\.html\.gz$/);
    await snapshots.put(key, Buffer.from('<html>page</html>'), 'text/html');
    expect((await snapshots.get(key))?.toString()).toBe('<html>page</html>');
    // The raw store's prune never touches snapshots, and the reverse.
    await raw.deleteDaysBefore('2026-12-31');
    expect(await snapshots.get(key)).not.toBeNull();
    expect(await snapshots.deleteDaysBefore('2026-03-02')).toBe(1);
    expect(await snapshots.get(key)).toBeNull();
  }, 30_000);

  it('prunes cached images by age', async () => {
    await client!.send(new PutObjectCommand({ Bucket: s3!.bucket, Key: 'img/abc', Body: 'x' }));
    await client!.send(new PutObjectCommand({ Bucket: s3!.bucket, Key: 'raw/keep-me', Body: 'x' }));
    expect(
      await deleteObjectsOlderThan(client!, s3!.bucket, 'img/', new Date(Date.now() - 86_400_000)),
    ).toBe(0);
    expect(
      await deleteObjectsOlderThan(client!, s3!.bucket, 'img/', new Date(Date.now() + 60_000)),
    ).toBe(1);
    expect(await listKeys()).toContain('raw/keep-me');
    expect(await listKeys()).not.toContain('img/abc');
  }, 30_000);

  it('refuses requests with wrong credentials', async () => {
    const intruder = new S3Client({
      endpoint: s3!.endpoint,
      region: s3!.region,
      forcePathStyle: true,
      credentials: { accessKeyId: 'nope', secretAccessKey: 'nope' },
    });
    await expect(
      s3RawPayloadStore(intruder, s3!.bucket).put('raw/x', Buffer.from('x'), null),
    ).rejects.toThrow();
    intruder.destroy();
  });
});
