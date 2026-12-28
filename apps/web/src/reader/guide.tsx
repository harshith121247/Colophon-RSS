'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateMe, type Me } from '../lib/api';

/** Shown once, above the first list a new reader gets; closing it closes it on every device. */
export function Guide({ me, onShortcuts }: { me: Me; onShortcuts: () => void }) {
  const client = useQueryClient();
  const close = useMutation({
    mutationFn: () => updateMe({ preferences: { guideSeen: true } }),
    // Gone at once. If saving fails it is simply shown again next time.
    onMutate: () => {
      client.setQueryData<Me>(['me'], {
        ...me,
        preferences: { ...me.preferences, guideSeen: true },
      });
    },
  });
  return (
    <section className="guide" aria-label="Getting started">
      <h2>Three things to know</h2>
      <ol>
        <li>
          <strong>Open an article, then keep going.</strong> At the bottom is a button for the next
          one. On a keyboard, press <kbd>j</kbd>.
        </li>
        <li>
          <strong>Star it or save it.</strong> Star what you liked, save what you want to read
          later. Both stay until you remove them.
        </li>
        <li>
          <strong>You can finish.</strong> When you reach the end, you’re done. Too much today? Mark
          all as read. Undo brings it back.
        </li>
      </ol>
      <p className="actions">
        <button
          className="primary"
          onClick={() => {
            close.mutate();
          }}
        >
          Got it
        </button>
        <button className="quiet keys-only" onClick={onShortcuts}>
          See all shortcuts
        </button>
      </p>
    </section>
  );
}
