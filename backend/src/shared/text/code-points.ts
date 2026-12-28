/** Counts Unicode code points: String.length would count most emoji twice. */
export function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}
