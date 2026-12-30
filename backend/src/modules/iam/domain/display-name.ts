import { plainTextProblem } from '../../../shared/text/plain-text.js';
import type { User } from './user.js';

/** Returns why a trimmed name is refused. An empty one is fine: it clears the name. */
export function displayNameProblem(name: string): string | undefined {
  return plainTextProblem(name, 50);
}

export interface PublicNameRepository {
  /** Leaves out users who are not active or have no name. */
  findNames(ids: readonly string[], signal: AbortSignal): Promise<{ id: string; name: string }[]>;
}

export interface ProfileRepository {
  /** Null clears the name. Returns undefined when the account is not active. */
  setDisplayName(
    userId: string,
    displayName: string | null,
    signal: AbortSignal,
  ): Promise<User | undefined>;
}
