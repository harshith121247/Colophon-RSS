'use client';

import { useEffect, useRef } from 'react';

/**
 * One thing the reader can do. The keyboard, the command menu, every menu's hints and the
 * shortcut list all read the same registry, so they can never disagree.
 */
export interface Command {
  id: string;
  label: string;
  /** `j`, `Shift A`, `g s` (one after the other), `Ctrl K`. */
  key?: string;
  group: string;
  run: () => void;
  /** Left out of the command menu while it can't do anything. */
  off?: boolean;
}

/** The registry's name for a pressed key. */
export function keyName(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey'>,
): string {
  if (e.ctrlKey || e.metaKey) return `Ctrl ${e.key.toUpperCase()}`;
  return e.shiftKey && /^[A-Z]$/i.test(e.key) ? `Shift ${e.key.toUpperCase()}` : e.key;
}

const TYPING = 'input:not([type="radio"], [type="checkbox"]), textarea, select';

/** Runs commands from the keyboard. Off while a dialog or menu is open, and while typing. */
export function useShortcuts(commands: Command[], paused: boolean) {
  const latest = useRef({ commands, paused });
  useEffect(() => {
    latest.current = { commands, paused };
  });
  useEffect(() => {
    let first: { key: string; at: number } | null = null;
    const listen = (e: KeyboardEvent) => {
      const { commands: all, paused: off } = latest.current;
      if (e.defaultPrevented || e.altKey || off) return;
      // Holding Shift or Ctrl is not a key of its own.
      if (['Shift', 'Control', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return;
      const target = e.target instanceof Element ? e.target : null;
      const name = keyName(e);
      const typing = target?.closest(TYPING) ?? null;
      if (typing && !name.startsWith('Ctrl ')) return;
      // Enter and Space belong to the button or link that has the focus.
      if ((name === 'Enter' || name === ' ') && target?.closest('button, a, summary')) return;
      const second = first && e.timeStamp - first.at < 1500 ? `${first.key} ${name}` : null;
      first = null;
      const hit = all.find((c) => !c.off && c.key !== undefined && c.key === (second ?? name));
      if (hit) {
        e.preventDefault();
        hit.run();
      } else if (!second && all.some((c) => c.key?.startsWith(`${name} `))) {
        first = { key: name, at: e.timeStamp };
      }
    };
    addEventListener('keydown', listen);
    return () => {
      removeEventListener('keydown', listen);
    };
  }, []);
}
