import {
  contentJobSchema,
  extractJobSchema,
  importJobSchema,
  outboxJobId,
} from '@colophon/contracts';
import {
  ENTRIES_INGESTED_TOPIC,
  ENTRY_EXTRACT_TOPIC,
  IMPORT_REQUESTED_TOPIC,
  type OutboxMessage,
} from '@colophon/core';
import type { Logger } from '@colophon/observability';
import type { OutboxRoute, RelayedJob } from './tick';

function relay(
  topic: string,
  parse: (message: OutboxMessage) => { success: true; data: unknown } | { success: false },
  enqueue: (jobs: RelayedJob[]) => Promise<void>,
): OutboxRoute {
  return {
    topic,
    toJob(message: OutboxMessage, logger: Logger) {
      const parsed = parse(message);
      if (!parsed.success) {
        logger.error({ outboxId: message.id, topic }, 'malformed outbox row skipped');
        return null;
      }
      return { id: outboxJobId(message.id), data: parsed.data };
    },
    enqueue,
  };
}

/** `entries.ingested` → content queue: sanitize the entries one ingest touched. */
export function contentRoute(enqueue: (jobs: RelayedJob[]) => Promise<void>): OutboxRoute {
  return relay(
    ENTRIES_INGESTED_TOPIC,
    (m) => contentJobSchema.safeParse({ entryIds: (m.payload as { entryIds?: unknown }).entryIds }),
    enqueue,
  );
}

/** `entry.extract` → extract queue: fetch the whole article for a teaser entry. */
export function extractRoute(enqueue: (jobs: RelayedJob[]) => Promise<void>): OutboxRoute {
  return relay(ENTRY_EXTRACT_TOPIC, (m) => extractJobSchema.safeParse(m.payload), enqueue);
}

/** `import.requested` → import queue: follow the feeds of an uploaded OPML file. */
export function importRoute(enqueue: (jobs: RelayedJob[]) => Promise<void>): OutboxRoute {
  return relay(IMPORT_REQUESTED_TOPIC, (m) => importJobSchema.safeParse(m.payload), enqueue);
}
