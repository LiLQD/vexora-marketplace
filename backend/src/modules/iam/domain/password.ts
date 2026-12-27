import { COMMON_PASSWORDS } from './common-passwords.js';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
}

/** Counts code points: String.length would count most emoji twice. */
function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** Returns why a password is refused. Passwords are never trimmed or normalized. */
export function passwordProblem(password: string): string | undefined {
  const length = codePoints(password);
  if (length < 15 || length > 128) return 'must contain between 15 and 128 Unicode characters';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'choose a less common password';
  return undefined;
}
