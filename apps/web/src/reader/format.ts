/** Words and numbers shown to the reader. */

const day = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(date);

/** `8:05` today, `Yesterday`, `Monday` within a week, then `12 Dec` or `12 Dec 2025`. */
export function when(iso: string, now: Date, timeZone: string): string {
  const date = new Date(iso);
  const days = Math.round(
    (Date.parse(day(now, timeZone)) - Date.parse(day(date, timeZone))) / 86_400_000,
  );
  const show = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).format(date);
  if (days <= 0) return show({ hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return show({ weekday: 'long' });
  const sameYear = day(date, timeZone).slice(0, 4) === day(now, timeZone).slice(0, 4);
  return show({ day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** `tomorrow`, `in 3 days`, `in a week`, `in 3 weeks`. */
export function inDays(date: Date, now: Date): string {
  const days = Math.max(1, Math.round((date.getTime() - now.getTime()) / 86_400_000));
  if (days === 1) return 'tomorrow';
  if (days === 7) return 'in a week';
  return days % 7 === 0 ? `in ${String(days / 7)} weeks` : `in ${String(days)} days`;
}

/** A comfortable reading pace for articles on a screen. */
const WORDS_PER_MINUTE = 230;

export const minutesFor = (words: number | null) =>
  words ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : null;

/** Joined with non-breaking spaces, so a time never splits across lines. */
export function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)}\u00a0min`;
  return rest === 0
    ? `${String(hours)}\u00a0h`
    : `${String(hours)}\u00a0h\u00a0${String(rest)}\u00a0min`;
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** Unread counts stop growing on screen where they stop being useful. */
export const countLabel = (n: number) => (n >= 1000 ? '999+' : String(n));
