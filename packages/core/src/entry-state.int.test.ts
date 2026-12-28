import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { entryUserState } from '@colophon/db';
import { describeIntegration } from '@colophon/testing';
import { eq } from 'drizzle-orm';
import * as fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  countUnread,
  getEntry,
  getEntryStates,
  markAllRead,
  markRead,
  markUnread,
  setSaved,
  setStarred,
  subscribe,
  undoLast,
} from './index';
import { eventsFor, eventTypes } from './test-helpers';

describeIntegration('entry state', () => {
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

  /** A user subscribed to a fresh feed with `n` entries. */
  async function setup(n = 5) {
    const user = await f.user();
    const feed = await f.feed();
    const posts = await f.entries(feed.id, n);
    const sub = await subscribe(ctx, user.id, { feedId: feed.id });
    return { user, feed, ids: posts.map((p) => p.id), sub };
  }

  it('lets an article of an open feed be read, starred and undone without following it', async () => {
    const user = await f.user();
    const feed = await f.feed();
    const [post] = await f.entries(feed.id, 1);
    const id = post!.id;
    const open = [feed.id];
    const look = () => getEntry(ctx.db, user.id, id, open);
    // Closed to those who don't follow it, unless it is open to everybody.
    await expect(getEntry(ctx.db, user.id, id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(markRead(ctx, user.id, [id])).rejects.toMatchObject({ code: 'not_found' });
    expect(await look()).toMatchObject({ read: false, starred: false });

    await markRead(ctx, user.id, [id], open);
    expect(await look()).toMatchObject({ read: true });
    await undoLast(ctx, user.id);
    expect(await look()).toMatchObject({ read: false });

    // Once starred it is the reader's own, open feed or not, and can be unstarred again.
    await setStarred(ctx, user.id, [id], true, open);
    expect(await getEntry(ctx.db, user.id, id)).toMatchObject({ starred: true });
    await setStarred(ctx, user.id, [id], false);
    expect(await look()).toMatchObject({ starred: false });
  });

  const readFlags = async (userId: string, ids: number[]) =>
    (await getEntryStates(ctx.db, userId, ids)).map((s) => s.read);

  it('new subscriptions start fully unread', async () => {
    const { user, ids, sub } = await setup(3);
    expect(await readFlags(user.id, ids)).toEqual([false, false, false]);
    expect(await countUnread(ctx.db, user.id, sub.id)).toBe(3);
  });

  it('marks entries read and unread, with one event group per action', async () => {
    const { user, ids, sub } = await setup(4);
    const first = await markRead(ctx, user.id, [ids[0]!, ids[2]!]);
    expect(first.changed).toBe(2);
    expect(await readFlags(user.id, ids)).toEqual([true, false, true, false]);
    expect(await countUnread(ctx.db, user.id, sub.id)).toBe(2);

    await markUnread(ctx, user.id, [ids[0]!]);
    expect(await readFlags(user.id, ids)).toEqual([false, false, true, false]);

    const events = await eventsFor(ctx.db, user.id);
    expect(events.map((e) => e.type)).toEqual([
      'subscription.created',
      'entry.read',
      'entry.read',
      'entry.unread',
    ]);
    // The two reads were one action: one group, undone together.
    expect(events[1]?.groupId).toBe(events[2]?.groupId);
    expect(events[1]?.groupId).toBe(first.group?.groupId);
    expect(events[3]?.groupId).not.toBe(events[1]?.groupId);
  });

  it('repeating an action changes nothing and records nothing', async () => {
    const { user, ids } = await setup(2);
    await markRead(ctx, user.id, [ids[0]!]);
    const again = await markRead(ctx, user.id, [ids[0]!]);
    expect(again).toEqual({ changed: 0, group: null });
    expect(await eventTypes(ctx.db, user.id)).toEqual(['subscription.created', 'entry.read']);
  });

  it('bulk actions are all-or-nothing', async () => {
    const { user, ids } = await setup(2);
    const otherFeed = await f.feed();
    const [foreign] = await f.entries(otherFeed.id, 1);
    await expect(markRead(ctx, user.id, [ids[0]!, foreign!.id])).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await readFlags(user.id, ids)).toEqual([false, false]);
    expect(await eventTypes(ctx.db, user.id)).toEqual(['subscription.created']);
  });

  it('mark all read moves the watermark with a single row update', async () => {
    const { user, ids, sub } = await setup(5);
    await markRead(ctx, user.id, [ids[4]!]); // read ahead of the watermark
    await markAllRead(ctx, user.id, sub.id);

    expect(await readFlags(user.id, ids)).toEqual([true, true, true, true, true]);
    expect(await countUnread(ctx.db, user.id, sub.id)).toBe(0);
    // The read-ahead exception was cleared, keeping state sparse.
    const leftover = await ctx.db
      .select()
      .from(entryUserState)
      .where(eq(entryUserState.userId, user.id));
    expect(leftover).toEqual([]);

    const last = (await eventsFor(ctx.db, user.id)).at(-1);
    expect(last).toMatchObject({
      type: 'subscription.marked_all_read',
      payload: {
        subscriptionId: sub.id,
        previousWatermark: 0,
        watermark: ids[4],
        clearedOverrides: [{ entryId: ids[4], override: true }],
      },
    });
  });

  it('new entries after mark-all-read arrive unread', async () => {
    const { user, feed, sub } = await setup(3);
    await markAllRead(ctx, user.id, sub.id);
    const fresh = await f.entries(feed.id, 2);
    expect(await countUnread(ctx.db, user.id, sub.id)).toBe(2);
    expect(
      await readFlags(
        user.id,
        fresh.map((e) => e.id),
      ),
    ).toEqual([false, false]);
  });

  it('mark all read on an already-read feed is a no-op', async () => {
    const { user, sub } = await setup(2);
    await markAllRead(ctx, user.id, sub.id);
    expect(await markAllRead(ctx, user.id, sub.id)).toEqual({ changed: 0, group: null });
  });

  it('stars and saves with timestamps and reversible events', async () => {
    const { user, ids } = await setup(1);
    const id = ids[0]!;
    await setStarred(ctx, user.id, id, true);
    ctx.clock.advance(60_000);
    await setSaved(ctx, user.id, id, true);
    expect(await getEntryStates(ctx.db, user.id, [id])).toEqual([
      { entryId: id, read: false, starred: true, saved: true },
    ]);

    await setStarred(ctx, user.id, id, false);
    const events = await eventsFor(ctx.db, user.id);
    expect(events.map((e) => e.type)).toEqual([
      'subscription.created',
      'entry.starred',
      'entry.saved',
      'entry.unstarred',
    ]);
    expect(events[3]?.payload).toEqual({ entryId: id, previousAt: '2026-06-01T12:00:00.000Z' });
  });

  it('starred entries survive mark-all-read', async () => {
    const { user, ids, sub } = await setup(2);
    await setStarred(ctx, user.id, ids[0]!, true);
    await markAllRead(ctx, user.id, sub.id);
    expect(await getEntryStates(ctx.db, user.id, [ids[0]!])).toEqual([
      { entryId: ids[0], read: true, starred: true, saved: false },
    ]);
  });

  describe('isolation between users', () => {
    it("hides another user's entries and state", async () => {
      const alice = await setup(2);
      const bob = await f.user();
      await setStarred(ctx, alice.user.id, alice.ids[0]!, true);

      expect(await getEntryStates(ctx.db, bob.id, alice.ids)).toEqual([]);
      for (const attempt of [
        () => markRead(ctx, bob.id, [alice.ids[0]!]),
        () => setStarred(ctx, bob.id, alice.ids[0]!, false),
        () => markAllRead(ctx, bob.id, alice.sub.id),
        () => countUnread(ctx.db, bob.id, alice.sub.id),
      ]) {
        await expect(attempt()).rejects.toMatchObject({ code: 'not_found' });
      }
      expect(await eventTypes(ctx.db, bob.id)).toEqual([]);

      // Bob subscribing to the same feed sees his own, independent state.
      await subscribe(ctx, bob.id, { feedId: alice.feed.id });
      expect(await getEntryStates(ctx.db, bob.id, alice.ids)).toEqual([
        { entryId: alice.ids[0], read: false, starred: false, saved: false },
        { entryId: alice.ids[1], read: false, starred: false, saved: false },
      ]);
    });
  });

  it('agrees with the one-row-per-entry model for random action sequences', async () => {
    type Op =
      | { kind: 'read' | 'unread'; index: number }
      | { kind: 'markAllRead'; upToIndex: number | null };
    const N = 6;
    const opArb: fc.Arbitrary<Op> = fc.oneof(
      fc.record({
        kind: fc.constantFrom('read' as const, 'unread' as const),
        index: fc.integer({ min: 0, max: N - 1 }),
      }),
      fc.record({
        kind: fc.constant('markAllRead' as const),
        upToIndex: fc.option(fc.integer({ min: 0, max: N - 1 })),
      }),
    );

    await fc.assert(
      fc.property(fc.array(opArb, { maxLength: 12 }), async (ops) => {
        const { user, ids, sub } = await setup(N);
        const expected = new Set<number>();
        for (const op of ops) {
          if (op.kind === 'markAllRead') {
            const upTo = op.upToIndex ?? N - 1;
            await markAllRead(ctx, user.id, sub.id, op.upToIndex === null ? undefined : ids[upTo]);
            for (let i = 0; i <= upTo; i++) expected.add(i);
          } else if (op.kind === 'read') {
            await markRead(ctx, user.id, [ids[op.index]!]);
            expected.add(op.index);
          } else {
            await markUnread(ctx, user.id, [ids[op.index]!]);
            expected.delete(op.index);
          }
        }
        expect(await readFlags(user.id, ids)).toEqual(ids.map((_, i) => expected.has(i)));
        expect(await countUnread(ctx.db, user.id, sub.id)).toBe(N - expected.size);
      }),
      { numRuns: 40 },
    );
  }, 120_000);
});
