/** The page's side of reading without a connection; `public/sw.js` does the keeping. */
import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

const LIBRARY = 'colophon-library-v1';

/** Not in development: its files change under the same address. */
const supported = () =>
  process.env.NODE_ENV === 'production' &&
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator;

export async function startOffline(): Promise<void> {
  // The library assumes a connection until told otherwise; a page can also open without one.
  onlineManager.setOnline(navigator.onLine);
  if (!supported()) return;
  // Private windows and old browsers may refuse; the app works the same without it.
  await navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

/** Asks for a list (by its API address) and its articles to be kept on this device. */
export async function keepOffline(list: string, ids: number[]): Promise<void> {
  if (!supported()) return;
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  const { active } = await navigator.serviceWorker.ready;
  const assets = performance
    .getEntriesByType('resource')
    .map((r) => new URL(r.name).pathname)
    .filter((path) => path.startsWith('/_next/static/'));
  active?.postMessage({ type: 'keep', list, ids: ids.slice(0, 30), assets });
}

/** Removes every article kept on this device. The service worker does so too, on its own. */
export async function forgetOffline(): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.delete(LIBRARY).catch(() => false);
}

export const useOnline = () =>
  useSyncExternalStore(
    (changed) => onlineManager.subscribe(changed),
    () => onlineManager.isOnline(),
    () => true,
  );
