'use client';

import type { LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Command } from './commands';

export const Icon = ({ of: Glyph }: { of: LucideIcon }) => (
  <Glyph size={17} strokeWidth={1.6} aria-hidden="true" />
);

export const Keys = ({ of }: { of: string | undefined }) =>
  of ? (
    <span className="keys" aria-hidden="true">
      {of.split(' ').map((key) => (
        <kbd key={key}>{key === 'Escape' ? 'Esc' : key}</kbd>
      ))}
    </span>
  ) : null;

/** A website's own icon, or its first letter when there is none (or it won't load). */
export function FeedIcon({ title, icon }: { title: string | null; icon?: string | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  return icon && icon !== broken ? (
    <img
      className="favicon"
      src={icon}
      alt=""
      loading="lazy"
      onError={() => {
        setBroken(icon);
      }}
    />
  ) : (
    <span className="favicon" aria-hidden="true">
      {(title ?? '?').replace(/^the /i, '').trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** A box over the page. The browser keeps the focus inside and closes it on Escape. */
export function Dialog({
  title,
  onClose,
  children,
  wide = false,
  bare = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  /** Without a heading row (the command menu); the title still names it for screen readers. */
  bare?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? ' dialog-wide' : ''}${bare ? ' dialog-bare' : ''}`}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        // Only the backdrop belongs to the dialog itself.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-box">
        {bare ? (
          <h2 id={id} className="sr">
            {title}
          </h2>
        ) : (
          <header>
            <h2 id={id}>{title}</h2>
            <button className="quiet" onClick={onClose}>
              Close
            </button>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}

/** A small menu under its button. */
export function Menu({
  label,
  about,
  icon,
  open,
  setOpen,
  children,
}: {
  label: string;
  /** What it acts on, for screen readers, when several menus share a label. */
  about?: string;
  icon: LucideIcon;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !box.current?.parentElement?.contains(e.target))
        setOpen(false);
    };
    addEventListener('pointerdown', away);
    return () => {
      removeEventListener('pointerdown', away);
    };
  }, [open, setOpen]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.findIndex((item) => item === document.activeElement);
    items[(at + by + items.length) % items.length]?.focus();
  };
  return (
    <div className="menu-anchor">
      <button
        ref={button}
        className="quiet"
        aria-label={about && `${label} ${about}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon of={icon} /> {label}
      </button>
      {open && (
        <div className="menu" role="menu" aria-label={label} ref={box} onKeyDown={onKeyDown}>
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  command,
  label,
  onSelect,
}: {
  command?: Command;
  label?: string;
  onSelect: () => void;
}) {
  return (
    <button
      role="menuitem"
      tabIndex={-1}
      onClick={() => {
        onSelect();
        command?.run();
      }}
    >
      {label ?? command?.label}
      <Keys of={command?.key} />
    </button>
  );
}

export function Toast({
  toast,
  undo,
}: {
  toast: { text: string; undo: boolean } | null;
  undo: () => void;
}) {
  return (
    <div className="toasts" role="status">
      {toast && (
        <p className="toast">
          {toast.text}
          {toast.undo && (
            <button className="link" onClick={undo}>
              Undo
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** The photos that come with the app (`public/pictures`). */
export type Picture = 'rocket' | 'hubble' | 'brick' | 'coffee';

/** Narrower than this is a logo or an icon, not a photo to fill a card with. */
const SMALLEST_PHOTO = 240;

/** Fills a card with the first of these photos that loads and is large enough. */
export function Photo({ from, fallback }: { from: string[]; fallback: Picture }) {
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set());
  const src = from.find((s) => !refused.has(s));
  if (src === undefined) return <img src={`/pictures/${fallback}.jpg`} alt="" />;
  const refuse = () => {
    setRefused((before) => new Set(before).add(src));
  };
  return (
    <img
      key={src}
      src={src}
      alt=""
      onError={refuse}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth < SMALLEST_PHOTO) refuse();
      }}
    />
  );
}
