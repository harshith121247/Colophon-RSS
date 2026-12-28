/**
 * How saved articles come back for another look (ADR 0017), shared by the server, which decides,
 * and the web app, which shows the result at once.
 */

/** Days until an article returns the first, second and third time. */
export const RETURN_STEPS = {
  sooner: [1, 3, 7],
  usual: [3, 7, 21],
  later: [7, 21, 63],
  never: [],
} as const satisfies Record<string, readonly number[]>;
export type ReturnPace = keyof typeof RETURN_STEPS;
export const RETURN_PACES = ['usual', 'sooner', 'later', 'never'] as const satisfies ReturnPace[];

/** After this many times an article stays in Saved and is not brought up again. */
export const MAX_RETURNS = 3;

/** When an article that already came back `times` times returns, or null for never. */
export function nextReturn(pace: ReturnPace, times: number, now: Date): Date | null {
  const days = RETURN_STEPS[pace][times];
  return days === undefined ? null : new Date(now.getTime() + days * 86_400_000);
}
