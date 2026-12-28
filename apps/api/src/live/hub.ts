/**
 * Live updates (ADR 0011). Each API process holds one Redis subscription and fans notices
 * out to the readers connected to it over server-sent events. A notice only says that
 * something changed (new entries in a feed, an action on another device, import progress);
 * the client then refetches counts or lists through the normal, authorized routes, so this
 * channel never carries article content or another reader's data.
 */
import { LIVE_CHANNEL, liveNoticeSchema, type LiveNotice } from '@colophon/contracts';
import { followedFeedIds, type CoreContext } from '@colophon/core';
import type { Logger } from '@colophon/observability';
import type { Redis } from 'ioredis';

/** Writes one SSE event to a connection. */
export type SendEvent = (event: string, data: unknown) => void;

interface Connection {
  send: SendEvent;
  close: () => void;
}

interface Reader {
  connections: Connection[];
  /** Feeds the reader follows, to filter `entries` notices; reloaded on their `state` notices. */
  feedIds: Set<number>;
}

export interface LiveHub {
  /** Registers a connection; returns the function that unregisters it. */
  connect(userId: string, connection: Connection): Promise<() => void>;
  publish(notice: LiveNotice): Promise<void>;
  /** Connected readers and connections (for metrics and tests). */
  size(): { readers: number; connections: number };
  close(): Promise<void>;
}

export interface LiveHubDeps {
  /** Commands connection (publishing). */
  redis: Redis;
  db: CoreContext['db'];
  logger: Logger;
  /** Open streams per reader; the oldest closes when a new one would exceed this. */
  maxConnectionsPerUser: number;
  /** Tests use their own channel so parallel suites don't see each other's notices. */
  channel?: string;
}

export async function createLiveHub(deps: LiveHubDeps): Promise<LiveHub> {
  const channel = deps.channel ?? LIVE_CHANNEL;
  const readers = new Map<string, Reader>();
  // A subscribed client can only run subscribe commands, so it gets its own connection.
  const subscriber = deps.redis.duplicate();

  async function loadFeeds(userId: string): Promise<Set<number>> {
    return new Set(await followedFeedIds(deps.db, userId));
  }

  function broadcast(reader: Reader, event: string, data: unknown) {
    for (const c of reader.connections) c.send(event, data);
  }

  function deliver(notice: LiveNotice) {
    switch (notice.type) {
      case 'entries': {
        // At v1 scale (hundreds of readers) a scan is cheaper than keeping a feed index.
        for (const reader of readers.values()) {
          const mine = notice.feedIds.filter((id) => reader.feedIds.has(id));
          if (mine.length > 0) broadcast(reader, 'entries', { feedIds: mine });
        }
        return;
      }
      case 'state': {
        const reader = readers.get(notice.userId);
        if (!reader) return;
        broadcast(reader, 'state', {});
        loadFeeds(notice.userId)
          .then((feeds) => {
            reader.feedIds = feeds;
          })
          .catch((err: unknown) => {
            deps.logger.warn({ err, userId: notice.userId }, 'live feeds not reloaded');
          });
        return;
      }
      case 'import': {
        const reader = readers.get(notice.userId);
        if (!reader) return;
        broadcast(reader, 'import', {
          importId: notice.importId,
          status: notice.status,
          total: notice.total,
          processed: notice.processed,
        });
        return;
      }
    }
  }

  subscriber.on('message', (from: string, message: string) => {
    if (from !== channel) return;
    let raw: unknown;
    try {
      raw = JSON.parse(message);
    } catch {
      deps.logger.warn({ channel }, 'unreadable live notice dropped');
      return;
    }
    const parsed = liveNoticeSchema.safeParse(raw);
    if (!parsed.success) {
      deps.logger.warn({ channel }, 'malformed live notice dropped');
      return;
    }
    deliver(parsed.data);
  });
  await subscriber.subscribe(channel);

  return {
    async connect(userId, connection) {
      let reader = readers.get(userId);
      if (!reader) {
        reader = { connections: [], feedIds: await loadFeeds(userId) };
        readers.set(userId, reader);
      }
      reader.connections.push(connection);
      while (reader.connections.length > deps.maxConnectionsPerUser) {
        reader.connections.shift()?.close();
      }
      const current = reader;
      return () => {
        current.connections = current.connections.filter((c) => c !== connection);
        if (current.connections.length === 0 && readers.get(userId) === current)
          readers.delete(userId);
      };
    },
    async publish(notice) {
      await deps.redis.publish(channel, JSON.stringify(notice));
    },
    size() {
      let connections = 0;
      for (const r of readers.values()) connections += r.connections.length;
      return { readers: readers.size, connections };
    },
    async close() {
      for (const reader of readers.values()) for (const c of [...reader.connections]) c.close();
      readers.clear();
      await subscriber.quit();
    },
  };
}
