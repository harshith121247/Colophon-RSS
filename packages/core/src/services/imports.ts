/**
 * OPML import (ADR 0011). Uploading only parses the file and records a job; a worker then
 * follows the feeds one by one, saving progress after each, so a retry resumes where it
 * stopped and the reader can watch it happen. Everything an import does shares one event
 * group (the job's id), so a single undo removes the whole import.
 */
import { assertWithinQuota } from '@colophon/contracts';
import {
  importJobs,
  outbox,
  subscriptions,
  type ImportItem,
  type ImportReportLine,
} from '@colophon/db';
import { QuotaExceeded } from '@colophon/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { CoreContext } from '../context';
import { DomainError } from '../errors';
import { findOrCreateFeed } from './feeds';
import { findOrCreateFolder } from './folders';
import { subscribe } from './subscriptions';

/** Outbox topic: an import is waiting for the worker (relayed to the `import` queue). */
export const IMPORT_REQUESTED_TOPIC = 'import.requested';

/** Problems listed in the report, at most; the counts stay exact beyond it. */
export const MAX_IMPORT_REPORT = 1000;

export interface ImportStatusView {
  id: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  total: number;
  processed: number;
  added: number;
  skipped: number;
  failed: number;
  report: ImportReportLine[];
  createdAt: Date;
  finishedAt: Date | null;
}

const statusColumns = {
  id: importJobs.id,
  status: importJobs.status,
  total: importJobs.total,
  processed: importJobs.processed,
  added: importJobs.added,
  skipped: importJobs.skipped,
  failed: importJobs.failed,
  report: importJobs.report,
  createdAt: importJobs.createdAt,
  finishedAt: importJobs.finishedAt,
};

/** Records an import and queues it. One import per reader runs at a time. */
export async function startImport(
  ctx: CoreContext,
  userId: string,
  items: ImportItem[],
  maxEntries: number,
): Promise<ImportStatusView> {
  if (items.length === 0) throw new DomainError('invalid', 'This file has no feeds in it.');
  assertWithinQuota(
    'opml_entries',
    0,
    maxEntries,
    `This file lists ${String(items.length)} feeds; an import can add up to ${String(maxEntries)}. Split it and import each part.`,
    items.length,
  );
  return ctx.db.transaction(async (tx) => {
    const [busy] = await tx
      .select({ id: importJobs.id })
      .from(importJobs)
      .where(and(eq(importJobs.userId, userId), inArray(importJobs.status, ['pending', 'running'])))
      .limit(1);
    if (busy)
      throw new DomainError('conflict', 'An import is already running. Wait for it to finish.');
    const now = ctx.clock.now();
    const [job] = await tx
      .insert(importJobs)
      .values({
        id: ctx.ids.uuidv7(),
        userId,
        kind: 'opml',
        status: 'pending',
        total: items.length,
        items,
        createdAt: now,
        updatedAt: now,
      })
      .returning(statusColumns);
    if (!job) throw new Error('startImport: insert returned nothing');
    await tx.insert(outbox).values({
      topic: IMPORT_REQUESTED_TOPIC,
      payload: { importId: job.id },
      createdAt: now,
      availableAt: now,
    });
    return job;
  });
}

/** One of the reader's imports; other readers' come back as not found. */
export async function getImport(
  db: CoreContext['db'],
  userId: string,
  importId: string,
): Promise<ImportStatusView> {
  const [job] = await db
    .select(statusColumns)
    .from(importJobs)
    .where(and(eq(importJobs.id, importId), eq(importJobs.userId, userId)))
    .limit(1);
  if (!job) throw new DomainError('not_found', 'Import not found.');
  return job;
}

/** The reader's most recent import, if any (so a reopened page can show progress). */
export async function latestImport(db: CoreContext['db'], userId: string) {
  const [job] = await db
    .select(statusColumns)
    .from(importJobs)
    .where(eq(importJobs.userId, userId))
    .orderBy(desc(importJobs.createdAt))
    .limit(1);
  return job ?? null;
}

/** Finds a site-only line's feed. Supplied by the worker (core does no network I/O). */
export type ImportResolver = (siteUrl: string) => Promise<{ url: string } | { error: string }>;

export interface ImportProgress {
  importId: string;
  userId: string;
  status: ImportStatusView['status'];
  total: number;
  processed: number;
}

type Outcome = { kind: 'added' } | { kind: 'skipped' | 'failed'; reason: string };

function isWebAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

/**
 * Follows every feed of an import, resuming after the last saved line. Safe to run again:
 * a line done twice is reported as already followed.
 */
export async function runImport(
  ctx: CoreContext,
  importId: string,
  deps: { resolve: ImportResolver; onProgress?: (p: ImportProgress) => Promise<void> | void },
): Promise<ImportStatusView | null> {
  const [job] = await ctx.db.select().from(importJobs).where(eq(importJobs.id, importId)).limit(1);
  if (!job || job.status === 'done' || job.status === 'failed') return null;
  const userId = job.userId;
  const importCtx: CoreContext = { ...ctx, eventGroupId: job.id };
  await ctx.db
    .update(importJobs)
    .set({ status: 'running', updatedAt: ctx.clock.now() })
    .where(eq(importJobs.id, job.id));

  const folderCache = new Map<string, string>();
  async function folderFor(path: string[]): Promise<string | null> {
    let parentId: string | null = null;
    for (const name of path.slice(0, 2)) {
      const key = `${parentId ?? ''}/${name.toLowerCase()}`;
      let id = folderCache.get(key);
      if (!id) {
        id = await findOrCreateFolder(importCtx, userId, { name, parentId });
        folderCache.set(key, id);
      }
      parentId = id;
    }
    return parentId;
  }

  async function importOne(item: ImportItem): Promise<Outcome> {
    let url = item.xmlUrl;
    if (!url) {
      if (!item.htmlUrl) return { kind: 'failed', reason: 'No address for this line.' };
      if (!isWebAddress(item.htmlUrl)) return { kind: 'failed', reason: 'Not a web address.' };
      const found = await deps.resolve(item.htmlUrl);
      if ('error' in found) return { kind: 'failed', reason: found.error };
      url = found.url;
    }
    if (!isWebAddress(url)) return { kind: 'failed', reason: 'Not a web address.' };
    try {
      const feed = await findOrCreateFeed(ctx, url);
      const [already] = await ctx.db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(and(eq(subscriptions.userId, userId), eq(subscriptions.feedId, feed.id)))
        .limit(1);
      if (already) return { kind: 'skipped', reason: 'Already following.' };
      await subscribe(importCtx, userId, {
        feedId: feed.id,
        folderId: await folderFor(item.folders),
      });
      return { kind: 'added' };
    } catch (err) {
      if (err instanceof QuotaExceeded) return { kind: 'failed', reason: err.message };
      if (err instanceof DomainError) {
        return err.code === 'conflict'
          ? { kind: 'skipped', reason: 'Already following.' }
          : { kind: 'failed', reason: err.message };
      }
      throw err;
    }
  }

  for (let i = job.processed; i < job.items.length; i++) {
    const item = job.items[i];
    if (!item) break;
    const outcome = await importOne(item);
    const line: ImportReportLine | null =
      outcome.kind === 'added'
        ? null
        : {
            title: item.title,
            url: item.xmlUrl ?? item.htmlUrl,
            outcome: outcome.kind,
            reason: outcome.reason,
          };
    await ctx.db
      .update(importJobs)
      .set({
        processed: i + 1,
        added: sql`${importJobs.added} + ${outcome.kind === 'added' ? 1 : 0}`,
        skipped: sql`${importJobs.skipped} + ${outcome.kind === 'skipped' ? 1 : 0}`,
        failed: sql`${importJobs.failed} + ${outcome.kind === 'failed' ? 1 : 0}`,
        report: line
          ? sql`case when jsonb_array_length(${importJobs.report}) < ${MAX_IMPORT_REPORT}
              then ${importJobs.report} || ${JSON.stringify([line])}::jsonb else ${importJobs.report} end`
          : importJobs.report,
        updatedAt: ctx.clock.now(),
      })
      .where(eq(importJobs.id, job.id));
    await deps.onProgress?.({
      importId: job.id,
      userId,
      status: 'running',
      total: job.total,
      processed: i + 1,
    });
  }

  const now = ctx.clock.now();
  await ctx.db
    .update(importJobs)
    .set({ status: 'done', finishedAt: now, updatedAt: now })
    .where(eq(importJobs.id, job.id));
  const done = await getImport(ctx.db, userId, job.id);
  await deps.onProgress?.({
    importId: job.id,
    userId,
    status: 'done',
    total: done.total,
    processed: done.processed,
  });
  return done;
}

/** Marks an import failed (its job ran out of retries); what it added stays. */
export async function failImport(ctx: CoreContext, importId: string): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db
    .update(importJobs)
    .set({ status: 'failed', finishedAt: now, updatedAt: now })
    .where(and(eq(importJobs.id, importId), inArray(importJobs.status, ['pending', 'running'])));
}
