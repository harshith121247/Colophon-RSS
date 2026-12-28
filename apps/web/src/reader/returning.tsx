'use client';

import { MAX_RETURNS, type ReturnPace } from '@colophon/contracts';
import type { Item } from './data';
import { afterKeeping, isDue } from './due';
import { inDays } from './format';

/** Under an article that is back for another look: what to do with it, or what was done. */
export function AnotherLook({
  item,
  pace,
  onKeep,
  onRead,
  onLetGo,
}: {
  item: Item;
  pace: ReturnPace;
  onKeep: () => void;
  onRead: () => void;
  onLetGo: () => void;
}) {
  const now = new Date();
  if (!isDue(item, now)) {
    return (
      <p className="another-look muted">
        {!item.saved
          ? 'Let go. It’s no longer in Saved.'
          : item.backAt === null
            ? 'Kept in Saved.'
            : `Kept. It comes back ${inDays(new Date(item.backAt), now)}.`}
      </p>
    );
  }
  const { backAt } = afterKeeping(item, pace, now);
  const keep = backAt === null ? 'Keep in Saved' : `Keep, back ${inDays(new Date(backAt), now)}`;
  const name = item.title ?? 'Untitled';
  const last = item.timesBack >= MAX_RETURNS - 1;
  return (
    <div className="another-look">
      {last && <p>This was its last time back. Do you still want it?</p>}
      <button className="secondary" aria-label={`${keep}: ${name}`} onClick={onKeep}>
        {keep}
      </button>
      <button className="quiet" aria-label={`Read: ${name}`} onClick={onRead}>
        Read
      </button>
      <button className="quiet" aria-label={`Let go: ${name}`} onClick={onLetGo}>
        Let go
      </button>
    </div>
  );
}
