/**
 * Finds topics and websites by the words people really type: other forms of a word (farm,
 * farmers), the start of one, a longer one (aeroplanes for planes), and small typing mistakes.
 */

/** Said around the word that matters, as in "best websites about planes". */
const SMALL = new Set(
  'a about an and articles best blogs daily feeds for in latest my new news of on sites the tips to top updates websites with'.split(
    ' ',
  ),
);

/** Marks are kept: vowels in Hindi, Telugu and others are marks. Only Latin accents go. */
const split = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

/** The words of a search that carry its meaning. */
export function searchWords(text: string): string[] {
  const words = split(text);
  const main = words.filter((w) => !SMALL.has(w));
  return main.length > 0 ? main : words;
}

/** Words of their own: marketing is not about markets, nor news about new things. */
const WHOLE = new Set(['news', 'marketing', 'building', 'housing']);

/** Rough on purpose: it only has to treat forms of one word alike. */
function stem(word: string): string {
  if (WHOLE.has(word)) return word;
  const one = word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
  if (WHOLE.has(one)) return one;
  const root = one.replace(/(?:ing|er|e)$/, '');
  return root.length >= 3 ? root : one;
}

/** Whether two words are at most `most` typing mistakes apart (swapped letters are one). */
function near(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const same = a[i - 1] === b[j - 1];
      let cost = Math.min(
        (last[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (last[j - 1] ?? 0) + (same ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
    }
    before = last;
    last = row;
  }
  return (last[b.length] ?? most + 1) <= most;
}

type Test = (typed: string, word: string) => boolean;
const same: Test = (typed, word) => typed === word || stem(typed) === stem(word);
const starts: Test = (typed, word) => same(typed, word) || word.startsWith(typed);
/** Short words are left alone: horses are not houses. */
const loose: Test = (typed, word) =>
  starts(typed, word) ||
  (typed.length >= 5 && word.includes(typed)) ||
  (word.length >= 5 && typed.endsWith(word)) ||
  (typed.length >= 7 &&
    word.startsWith(typed.charAt(0)) &&
    near(typed, word, typed.length >= 10 ? 2 : 1));

interface Findable {
  name: string;
  words: string;
  sites: { title: string; about: string }[];
}

/**
 * Topics with the websites that fit; a topic that fits itself comes with all of them. Looser
 * ways are only tried when stricter ones find nothing, so "ai" finds AI and not aircraft. Last
 * of all one word of several is enough: "fighter jets" finds planes.
 */
export function findTopics<T extends Findable>(topics: T[], text: string): T[] {
  const typed = searchWords(text);
  if (typed.length === 0) return [];
  const find = (fits: Test, enough: 'every' | 'some') => {
    const suits = (within: string) => {
      const words = split(within);
      return typed[enough]((t) => words.some((w) => fits(t, w)));
    };
    // Best first: topics called that, then topics about it, then single websites.
    const called: T[] = [];
    const about: T[] = [];
    const single: T[] = [];
    for (const t of topics) {
      if (split(t.name).join(' ') === typed.join(' ')) called.unshift(t);
      else if (suits(t.name)) called.push(t);
      else if (suits(t.words)) about.push(t);
      else {
        // One word of several is too little to go on for a single website.
        if (enough === 'some') continue;
        const sites = t.sites.filter((s) => suits(`${s.title} ${s.about} ${t.name}`));
        if (sites.length > 0) single.push({ ...t, sites });
      }
    }
    return [...called, ...about, ...single];
  };
  for (const [fits, enough] of [
    [same, 'every'],
    [starts, 'every'],
    [loose, 'every'],
    [same, 'some'],
  ] as const) {
    const found = find(fits, enough);
    if (found.length > 0) return found;
  }
  return [];
}
