import { nextReturn, type ReturnPace } from '@colophon/contracts';
import type { Item } from './data';

export const isDue = (item: Item, now: Date) =>
  item.saved && item.backAt !== null && new Date(item.backAt) <= now;

/** What keeping a saved article does to it: the next date, or none after the last time. */
export function afterKeeping(
  item: Item,
  pace: ReturnPace,
  now: Date,
): Pick<Item, 'backAt' | 'timesBack'> {
  const timesBack = item.timesBack + 1;
  return { timesBack, backAt: nextReturn(pace, timesBack, now)?.toISOString() ?? null };
}
