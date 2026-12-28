import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DomainError } from './errors';
import {
  createFolder,
  createUser,
  deleteFolder,
  deleteUser,
  findOrCreateFeed,
  listSubscriptions,
  moveSubscription,
  renameFolder,
  subscribe,
  unsubscribe,
} from './index';
import { eventsFor, eventTypes } from './test-helpers';

describeIntegration('core services', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;
  let f: ReturnType<typeof factories>;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(() => {
    ctx = createTestContext(t!.db, Math.floor(Math.random() * 1e9));
    f = factories(ctx);
  });

  const expectDomainError = (code: DomainError['code']) =>
    expect.objectContaining({ name: 'DomainError', code }) as unknown;

  describe('accounts', () => {
    it('rejects duplicate emails regardless of case', async () => {
      await createUser(ctx, { email: 'Reader@Example.test' });
      await expect(createUser(ctx, { email: 'reader@example.TEST' })).rejects.toEqual(
        expectDomainError('conflict'),
      );
    });

    it('rejects invalid emails', async () => {
      await expect(createUser(ctx, { email: 'not-an-email' })).rejects.toEqual(
        expectDomainError('invalid'),
      );
    });

    it('deletes an account and all of its data immediately', async () => {
      const user = await f.user();
      const feed = await f.feed();
      const sub = await subscribe(ctx, user.id, { feedId: feed.id });
      await createFolder(ctx, user.id, { name: 'News' });
      expect(await deleteUser(ctx, user.id)).toBe(true);
      expect(await listSubscriptions(ctx.db, user.id)).toEqual([]);
      expect(await eventsFor(ctx.db, user.id)).toEqual([]);
      // The global feed survives; only the user's subscription went with them.
      expect(await findOrCreateFeed(ctx, feed.url)).toMatchObject({ id: feed.id });
      expect(sub.feedId).toBe(feed.id);
    });
  });

  describe('feeds', () => {
    it('shares one feed row per URL across users', async () => {
      const a = await findOrCreateFeed(ctx, 'https://shared.example.test/feed.xml');
      const b = await findOrCreateFeed(ctx, 'https://shared.example.test/feed.xml');
      expect(b.id).toBe(a.id);
    });
  });

  describe('subscriptions', () => {
    it('enforces the subscription quota per user, counting only their own', async () => {
      const limited = { ...ctx, limits: { maxSubscriptions: 2 } };
      const user = await f.user();
      const other = await f.user();
      const feeds = [await f.feed(), await f.feed(), await f.feed()];
      await subscribe(limited, other.id, { feedId: feeds[0]!.id });
      await subscribe(limited, user.id, { feedId: feeds[0]!.id });
      await subscribe(limited, user.id, { feedId: feeds[1]!.id });
      await expect(subscribe(limited, user.id, { feedId: feeds[2]!.id })).rejects.toMatchObject({
        name: 'QuotaExceeded',
        code: 'quota_exceeded',
        quota: 'subscriptions',
        limit: 2,
      });
      // The refused subscribe left no row and no event behind.
      expect(await listSubscriptions(ctx.db, user.id)).toHaveLength(2);
      expect(await eventTypes(ctx.db, user.id)).toEqual([
        'subscription.created',
        'subscription.created',
      ]);
    });

    it('holds the quota under concurrent subscribes', async () => {
      const limited = { ...ctx, limits: { maxSubscriptions: 3 } };
      const user = await f.user();
      const feeds = await Promise.all(Array.from({ length: 6 }, () => f.feed()));
      const results = await Promise.allSettled(
        feeds.map((feed) => subscribe(limited, user.id, { feedId: feed.id })),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      expect(await listSubscriptions(ctx.db, user.id)).toHaveLength(3);
    });

    it('subscribe, move, and unsubscribe each write one event in order', async () => {
      const user = await f.user();
      const feed = await f.feed();
      const folder = await createFolder(ctx, user.id, { name: 'Tech' });
      const sub = await subscribe(ctx, user.id, { feedId: feed.id, customTitle: 'My feed' });
      await moveSubscription(ctx, user.id, sub.id, folder.id);
      await unsubscribe(ctx, user.id, sub.id);

      const events = await eventsFor(ctx.db, user.id);
      expect(events.map((e) => e.type)).toEqual([
        'folder.created',
        'subscription.created',
        'subscription.moved',
        'subscription.deleted',
      ]);
      expect(events[2]?.payload).toEqual({
        subscriptionId: sub.id,
        fromFolderId: null,
        toFolderId: folder.id,
      });
      // The deletion event snapshots everything needed to undo it.
      expect(events[3]?.payload).toMatchObject({
        subscriptionId: sub.id,
        feedId: feed.id,
        folderId: folder.id,
        customTitle: 'My feed',
        readWatermarkEntryId: 0,
      });
    });

    it('rejects a duplicate subscription and records no event for it', async () => {
      const user = await f.user();
      const feed = await f.feed();
      await subscribe(ctx, user.id, { feedId: feed.id });
      await expect(subscribe(ctx, user.id, { feedId: feed.id })).rejects.toEqual(
        expectDomainError('conflict'),
      );
      expect(await eventTypes(ctx.db, user.id)).toEqual(['subscription.created']);
    });

    it('rolls back the event when the change fails (same transaction)', async () => {
      const user = await f.user();
      await expect(subscribe(ctx, user.id, { feedId: 987_654_321 })).rejects.toEqual(
        expectDomainError('not_found'),
      );
      expect(await eventTypes(ctx.db, user.id)).toEqual([]);
    });

    it('moving to the same folder is a no-op without an event', async () => {
      const user = await f.user();
      const feed = await f.feed();
      const sub = await subscribe(ctx, user.id, { feedId: feed.id });
      await moveSubscription(ctx, user.id, sub.id, null);
      expect(await eventTypes(ctx.db, user.id)).toEqual(['subscription.created']);
    });
  });

  describe('folders', () => {
    it('nests at most one level deep', async () => {
      const user = await f.user();
      const parent = await createFolder(ctx, user.id, { name: 'Parent' });
      const child = await createFolder(ctx, user.id, { name: 'Child', parentId: parent.id });
      await expect(
        createFolder(ctx, user.id, { name: 'Grandchild', parentId: child.id }),
      ).rejects.toEqual(expectDomainError('invalid'));
    });

    it('treats names case-insensitively within the same parent', async () => {
      const user = await f.user();
      await createFolder(ctx, user.id, { name: 'News' });
      await expect(createFolder(ctx, user.id, { name: '  news ' })).rejects.toEqual(
        expectDomainError('conflict'),
      );
      const other = await createFolder(ctx, user.id, { name: 'Other' });
      await expect(
        createFolder(ctx, user.id, { name: 'News', parentId: other.id }),
      ).resolves.toBeTruthy();
    });

    it('renames with an event recording both names', async () => {
      const user = await f.user();
      const folder = await createFolder(ctx, user.id, { name: 'Old' });
      await renameFolder(ctx, user.id, folder.id, 'New');
      const events = await eventsFor(ctx.db, user.id);
      expect(events.at(-1)).toMatchObject({
        type: 'folder.renamed',
        payload: { folderId: folder.id, from: 'Old', to: 'New' },
      });
    });

    it('deleting a folder moves its subscriptions to the root and snapshots them', async () => {
      const user = await f.user();
      const parent = await createFolder(ctx, user.id, { name: 'Parent' });
      const child = await createFolder(ctx, user.id, { name: 'Child', parentId: parent.id });
      const feedA = await f.feed();
      const feedB = await f.feed();
      const subA = await subscribe(ctx, user.id, { feedId: feedA.id, folderId: parent.id });
      const subB = await subscribe(ctx, user.id, { feedId: feedB.id, folderId: child.id });

      await deleteFolder(ctx, user.id, parent.id);

      const subs = await listSubscriptions(ctx.db, user.id);
      expect(subs.map((s) => s.folderId)).toEqual([null, null]);
      const deleted = (await eventsFor(ctx.db, user.id)).at(-1);
      expect(deleted?.type).toBe('folder.deleted');
      expect(deleted?.payload).toMatchObject({
        folderId: parent.id,
        childFolders: [{ id: child.id, name: 'Child' }],
      });
      expect(
        (deleted?.payload as { subscriptions: { id: string }[] }).subscriptions
          .map((s) => s.id)
          .sort(),
      ).toEqual([subA.id, subB.id].sort());
    });
  });

  describe('isolation between users', () => {
    it("never lets one user see or change another user's folders or subscriptions", async () => {
      const alice = await f.user();
      const bob = await f.user();
      const feed = await f.feed();
      const aliceFolder = await createFolder(ctx, alice.id, { name: 'Private' });
      const aliceSub = await subscribe(ctx, alice.id, { feedId: feed.id });

      const notFound = expectDomainError('not_found');
      await expect(renameFolder(ctx, bob.id, aliceFolder.id, 'Mine')).rejects.toEqual(notFound);
      await expect(deleteFolder(ctx, bob.id, aliceFolder.id)).rejects.toEqual(notFound);
      await expect(moveSubscription(ctx, bob.id, aliceSub.id, null)).rejects.toEqual(notFound);
      await expect(unsubscribe(ctx, bob.id, aliceSub.id)).rejects.toEqual(notFound);
      await expect(
        createFolder(ctx, bob.id, { name: 'Sneaky', parentId: aliceFolder.id }),
      ).rejects.toEqual(notFound);
      // Bob cannot file his own subscription into Alice's folder either.
      const bobSub = await subscribe(ctx, bob.id, { feedId: feed.id });
      await expect(moveSubscription(ctx, bob.id, bobSub.id, aliceFolder.id)).rejects.toEqual(
        notFound,
      );

      expect(await listSubscriptions(ctx.db, bob.id)).toEqual([bobSub]);
      expect(await eventTypes(ctx.db, alice.id)).toEqual([
        'folder.created',
        'subscription.created',
      ]);
    });
  });
});
