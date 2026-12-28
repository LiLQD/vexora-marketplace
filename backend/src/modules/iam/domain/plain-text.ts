import { codePoints } from './code-points.js';

// Control characters, line breaks, halves of characters, and marks that reverse
// the reading direction, which could make one text look like another.
const FORBIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;

/** Returns why one line of text written by a user is refused. */
export function plainTextProblem(text: string, limit: number): string | undefined {
  if (codePoints(text) > limit) return `must contain at most ${limit} Unicode characters`;
  if (FORBIDDEN.test(text)) return 'must not contain control characters';
  return undefined;
}
