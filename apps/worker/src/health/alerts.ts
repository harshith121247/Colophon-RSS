/**
 * Turns health reports into emails: when something stays wrong, once a day while it is, and when
 * it is over. Which alerts are open is kept in Redis, so a restart neither forgets nor repeats.
 */
import type { HealthCheck, HealthReport } from '@colophon/contracts';
import type { Redis } from 'ioredis';
import { z } from 'zod';

export const ALERTS_KEY = 'colophon:alerts';
const REMIND_MS = 24 * 3_600_000;

const openAlert = z.object({
  /** Reports in a row that said so. One bad moment is no alert. */
  seen: z.number(),
  /** Null until an email went out. */
  mailedAt: z.number().nullable(),
});

export type SendAlert = (mail: { subject: string; text: string }) => Promise<void>;

const lines = (checks: HealthCheck[]) => checks.map((c) => `- ${c.name}: ${c.detail}`).join('\n');

/** Returns how many alerts are open. If the email can't be sent, the next round tries again. */
export async function sendAlerts(
  report: HealthReport,
  deps: { redis: Redis; send: SendAlert; origin: string; key?: string },
): Promise<number> {
  const key = deps.key ?? ALERTS_KEY;
  const now = report.at.getTime();
  const stored = await deps.redis.hgetall(key);
  const news: HealthCheck[] = [];
  const over: HealthCheck[] = [];
  const next = new Map<string, z.infer<typeof openAlert> | null>();
  let open = 0;
  for (const check of report.checks) {
    const text = stored[check.id];
    const before = text === undefined ? null : openAlert.parse(JSON.parse(text));
    if (check.ok) {
      if (before?.mailedAt != null) over.push(check);
      if (before) next.set(check.id, null);
      continue;
    }
    open += 1;
    const seen = (before?.seen ?? 0) + 1;
    const mailedAt = before?.mailedAt ?? null;
    const due = seen >= 2 && (mailedAt === null || now - mailedAt >= REMIND_MS);
    if (due) news.push(check);
    next.set(check.id, { seen, mailedAt: due ? now : mailedAt });
  }
  if (news.length > 0 || over.length > 0) {
    const parts = [
      ...(news.length > 0 ? [`Needs a look:\n${lines(news)}`] : []),
      ...(over.length > 0 ? [`Fine again:\n${lines(over)}`] : []),
      `Everything at a glance: ${deps.origin}/admin`,
    ];
    await deps.send({
      subject:
        news.length > 0
          ? `Colophon needs a look: ${news.map((c) => c.name.toLowerCase()).join(', ')}`
          : `Colophon is fine again: ${over.map((c) => c.name.toLowerCase()).join(', ')}`,
      text: parts.join('\n\n'),
    });
  }
  for (const [id, state] of next)
    if (state === null) await deps.redis.hdel(key, id);
    else await deps.redis.hset(key, id, JSON.stringify(state));
  return open;
}
