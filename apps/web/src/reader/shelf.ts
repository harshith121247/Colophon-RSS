/**
 * What was opened today, for the shelf at the end of a list. Kept on this device only: it is
 * a small reward, not a record, and signing out clears it.
 */
const KEY = 'colophon.opened';

export interface Book {
  id: number;
  title: string;
  minutes: number;
}

const isBook = (b: unknown): b is Book =>
  typeof b === 'object' &&
  b !== null &&
  'id' in b &&
  typeof b.id === 'number' &&
  'title' in b &&
  typeof b.title === 'string' &&
  'minutes' in b &&
  typeof b.minutes === 'number';

const today = (now: Date) => now.toDateString();

export function openedToday(now = new Date()): Book[] {
  try {
    const shelf = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      day?: unknown;
      books?: unknown;
    } | null;
    return shelf?.day === today(now) && Array.isArray(shelf.books)
      ? shelf.books.filter(isBook)
      : [];
  } catch {
    return [];
  }
}

export function recordOpened(book: Book, now = new Date()): void {
  const books = openedToday(now);
  if (books.some((b) => b.id === book.id)) return;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ day: today(now), books: [...books, book].slice(-300) }),
    );
  } catch {
    // Private windows may refuse storage; the shelf just stays empty.
  }
}

export function clearShelf(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}

/** Up to this many articles, each gets its own book. */
const ALL_BOOKS = 10;
/** On busier days only the longest reads are books; the rest lie in the pile. */
const BUSY_BOOKS = 7;

/** Splits the day's reading into books and a pile, both in the order they were read. */
export function arrange(all: Book[]): { books: Book[]; pile: Book[] } {
  if (all.length <= ALL_BOOKS) return { books: all, pile: [] };
  const longest = new Set([...all].sort((a, b) => b.minutes - a.minutes).slice(0, BUSY_BOOKS));
  return { books: all.filter((b) => longest.has(b)), pile: all.filter((b) => !longest.has(b)) };
}
