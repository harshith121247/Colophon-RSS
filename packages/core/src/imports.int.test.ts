import { folders, importJobs, outbox, subscriptions } from '@colophon/db';
import {
  createTestContext,
  factories,
  startMigratedDatabase,
  type MigratedTestDatabase,
  type TestContext,
} from '@colophon/db/testing';
import { describeIntegration } from '@colophon/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  IMPORT_REQUESTED_TOPIC,
  createFolder,
  getImport,
  peekUndo,
  runImport,
  startImport,
  undoLast,
  type ImportProgress,
  type ImportResolver,
} from './index';

describeIntegration('OPML import', () => {
  let t: MigratedTestDatabase | undefined;
  let ctx: TestContext;

  beforeAll(async () => {
    t = await startMigratedDatabase();
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  beforeEach(() => {
    ctx = createTestContext(t!.db, Math.floor(Math.random() * 1e9));
  });

  const resolve: ImportResolver = (site) =>
    Promise.resolve(
      site.includes('nofeed')
        ? { error: 'We couldn’t find a feed at that address.' }
        : { url: `${site}feed.xml` },
    );

  const item = (xmlUrl: string | null, folders: string[] = [], htmlUrl: string | null = null) => ({
    title: xmlUrl ?? htmlUrl,
    xmlUrl,
    htmlUrl,
    folders,
  });

  const followed = async (userId: string) =>
    (await ctx.db.select().from(subscriptions).where(eq(subscriptions.userId, userId))).length;

  const folderNames = async (userId: string) =>
    (
      await ctx.db
        .select()
        .from(folders)
        .where(eq(folders.userId, userId))
        .orderBy(asc(folders.name))
    ).map((f) => f.name);

  it('queues an import and refuses empty files, oversized files, and a second at once', async () => {
    const user = await factories(ctx).user();
    await expect(startImport(ctx, user.id, [], 10)).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      startImport(ctx, user.id, [item('https://a.test/1'), item('https://a.test/2')], 1),
    ).rejects.toMatchObject({
      code: 'quota_exceeded',
      message: expect.stringMatching(/lists 2 feeds; an import can add up to 1/) as string,
    });
    const job = await startImport(ctx, user.id, [item('https://a.test/1')], 10);
    expect(job).toMatchObject({ status: 'pending', total: 1, processed: 0 });
    const [queued] = await ctx.db
      .select()
      .from(outbox)
      .where(eq(outbox.topic, IMPORT_REQUESTED_TOPIC));
    expect(queued?.payload).toMatchObject({ importId: job.id });
    await expect(startImport(ctx, user.id, [item('https://a.test/1')], 10)).rejects.toMatchObject({
      code: 'conflict',
    });
    const stranger = await factories(ctx).user();
    await expect(getImport(ctx.db, stranger.id, job.id)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('follows each feed into its folders and reports what it skipped or could not do', async () => {
    const user = await factories(ctx).user();
    const existing = await factories(ctx).feed({ url: 'https://known.test/rss' });
    const { subscribe } = await import('./index');
    await subscribe(ctx, user.id, { feedId: existing.id });
    await createFolder(ctx, user.id, { name: 'tech' });

    const job = await startImport(
      ctx,
      user.id,
      [
        item('https://a.test/rss', ['Tech']),
        item('https://b.test/rss', ['Tech', 'Rust']),
        item('https://known.test/rss', ['News']),
        item('ftp://c.test/rss'),
        item(null, ['Sites'], 'https://site.test/'),
        item(null, [], 'https://nofeed.test/'),
        item(null),
      ],
      100,
    );
    const progress: ImportProgress[] = [];
    const done = await runImport(ctx, job.id, {
      resolve,
      onProgress: (p) => void progress.push(p),
    });

    expect(done).toMatchObject({
      status: 'done',
      total: 7,
      processed: 7,
      added: 3,
      skipped: 1,
      failed: 3,
    });
    expect(done?.report).toEqual([
      {
        title: 'https://known.test/rss',
        url: 'https://known.test/rss',
        outcome: 'skipped',
        reason: 'Already following.',
      },
      {
        title: 'ftp://c.test/rss',
        url: 'ftp://c.test/rss',
        outcome: 'failed',
        reason: 'Not a web address.',
      },
      {
        title: 'https://nofeed.test/',
        url: 'https://nofeed.test/',
        outcome: 'failed',
        reason: 'We couldn’t find a feed at that address.',
      },
      { title: null, url: null, outcome: 'failed', reason: 'No address for this line.' },
    ]);
    // The existing "tech" folder is reused despite the different case; "News" is not
    // created because its only feed was already followed.
    expect(await folderNames(user.id)).toEqual(['Rust', 'Sites', 'tech']);
    expect(await followed(user.id)).toBe(4);
    expect(progress.map((p) => p.processed)).toEqual([1, 2, 3, 4, 5, 6, 7, 7]);
    expect(progress.at(-1)?.status).toBe('done');
    expect(await runImport(ctx, job.id, { resolve })).toBeNull();
  });

  it('resumes after the last saved line when its job is retried', async () => {
    const user = await factories(ctx).user();
    const job = await startImport(
      ctx,
      user.id,
      [1, 2, 3, 4].map((n) => item(`https://r${String(n)}.test/rss`)),
      100,
    );
    // As if the worker died after two lines.
    await ctx.db
      .update(importJobs)
      .set({ status: 'running', processed: 2, added: 2 })
      .where(eq(importJobs.id, job.id));
    const done = await runImport(ctx, job.id, { resolve });
    expect(done).toMatchObject({ processed: 4, added: 4 });
    expect(await followed(user.id)).toBe(2);
  });

  it('stops adding at the subscription limit and says why', async () => {
    const limited = { ...ctx, limits: { maxSubscriptions: 2 } };
    const user = await factories(ctx).user();
    const job = await startImport(
      limited,
      user.id,
      [1, 2, 3].map((n) => item(`https://q${String(n)}.test/rss`)),
      100,
    );
    const done = await runImport(limited, job.id, { resolve });
    expect(done).toMatchObject({ added: 2, failed: 1 });
    expect(done?.report[0]?.reason).toMatch(/follow up to 2 feeds/);
  });

  it('undoes as one step, removing only what the import added', async () => {
    const user = await factories(ctx).user();
    await createFolder(ctx, user.id, { name: 'Mine' });
    const job = await startImport(
      ctx,
      user.id,
      [
        item('https://u1.test/rss', ['Mine']),
        item('https://u2.test/rss', ['New']),
        item('https://u3.test/rss'),
      ],
      100,
    );

    // Not while it is still running.
    await ctx.db.update(importJobs).set({ status: 'running' }).where(eq(importJobs.id, job.id));
    await runImport(ctx, job.id, {
      resolve,
      onProgress: async (p) => {
        if (p.processed === 1)
          await expect(undoLast(ctx, user.id)).rejects.toMatchObject({ code: 'conflict' });
      },
    });

    expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Follow 3 feeds' });
    await undoLast(ctx, user.id);
    expect(await followed(user.id)).toBe(0);
    expect(await folderNames(user.id)).toEqual(['Mine']);
    expect(await peekUndo(ctx, user.id)).toMatchObject({ label: 'Create a folder' });
  });
});
