/**
 * Live updates (ADR 0011): workers and the API publish small notices on one Redis channel;
 * each API process relays the ones meant for its connected readers over SSE. Notices say
 * *that* something changed, never the content, so the client refetches what it shows.
 */
import { z } from 'zod';

export const LIVE_CHANNEL = 'colophon:live';

export const liveNoticeSchema = z.discriminatedUnion('type', [
  /** Feeds gained newly readable entries (sent by the content worker). */
  z.object({ type: z.literal('entries'), feedIds: z.array(z.number().int().positive()).max(1000) }),
  /** A reader changed something (another tab or device should refresh counts and lists). */
  z.object({ type: z.literal('state'), userId: z.uuid() }),
  /** Progress of a reader's OPML import. */
  z.object({
    type: z.literal('import'),
    userId: z.uuid(),
    importId: z.uuid(),
    status: z.enum(['pending', 'running', 'done', 'failed']),
    total: z.number().int(),
    processed: z.number().int(),
  }),
]);
export type LiveNotice = z.infer<typeof liveNoticeSchema>;
