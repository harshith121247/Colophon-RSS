'use client';

import { useEffect, useId, useState } from 'react';
import type { Command } from './commands';
import { Dialog, Keys } from './parts';

/** Every command, feed and folder, a few letters away. */
export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const id = useId();
  const words = text.trim().toLowerCase().split(/\s+/);
  const hits = commands
    .filter((c) => !c.off && words.every((w) => c.label.toLowerCase().includes(w)))
    .slice(0, 60);
  const option = (i: number) => `${id}-${String(i)}`;
  useEffect(() => {
    document.getElementById(`${id}-${String(at)}`)?.scrollIntoView({ block: 'nearest' });
  }, [at, id]);
  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <Dialog title="Command menu" onClose={onClose} bare>
      <input
        className="palette-input"
        autoFocus
        type="text"
        role="combobox"
        aria-label="Type a command, feed or folder"
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={hits[at] ? option(at) : undefined}
        placeholder="Type a command, feed or folder"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (by && hits.length > 0) {
            e.preventDefault();
            setAt((at + by + hits.length) % hits.length);
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            run(hits[at]);
          }
        }}
      />
      <ul id={id} role="listbox" aria-label="Commands" className="palette-list">
        {hits.map((c, i) => (
          <li
            key={c.id}
            id={option(i)}
            role="option"
            aria-selected={i === at}
            onMouseMove={() => {
              setAt(i);
            }}
            onClick={() => {
              run(c);
            }}
          >
            {c.label}
            <small>{c.group}</small>
            <Keys of={c.key} />
          </li>
        ))}
      </ul>
      {hits.length === 0 && <p className="palette-none muted">Nothing by that name.</p>}
    </Dialog>
  );
}

export function Help({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const keyed = commands.filter((c) => c.key);
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} wide>
      <div className="help">
        {[...new Set(keyed.map((c) => c.group))].map((group) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {keyed
                .filter((c) => c.group === group)
                .map((c) => (
                  <div key={c.id}>
                    <dt>{c.label}</dt>
                    <dd>
                      <Keys of={c.key} />
                      <span className="sr">{c.key}</span>
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
