import { codePoints } from './code-points.js';
import type { User } from './user.js';

// Control characters, line breaks, halves of characters, and marks that reverse
// the reading direction, which could make one name look like another.
const FORBIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;

/** Returns why a trimmed name is refused. An empty one is fine: it clears the name. */
export function displayNameProblem(name: string): string | undefined {
  if (codePoints(name) > 50) return 'must contain at most 50 Unicode characters';
  if (FORBIDDEN.test(name)) return 'must not contain control characters';
  return undefined;
}

export interface ProfileRepository {
  /** Null clears the name. Returns undefined when the account is not active. */
  setDisplayName(
    userId: string,
    displayName: string | null,
    signal: AbortSignal,
  ): Promise<User | undefined>;
}
