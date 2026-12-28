import type { TokenDigest } from './token.js';

export type SessionSummary = {
  id: string;
  createdAt: Date;
  /** Up to five minutes old, because use is recorded that rarely. */
  lastUsedAt: Date;
  /** The absolute limit. A session that is not used ends sooner. */
  expiresAt: Date;
  userAgent: string | null;
  /** Whether this is the session that asks. */
  current: boolean;
};

/** An aborted signal must leave no later effect. */
export interface SessionListRepository {
  /** Live sessions only: the current one, then the most recently used, at most 100. */
  list(userId: string, current: TokenDigest, signal: AbortSignal): Promise<SessionSummary[]>;
  /** Ends one live session of the user, which may be the current one. */
  removeOne(
    userId: string,
    current: TokenDigest,
    id: string,
    signal: AbortSignal,
  ): Promise<'removed' | 'removed_current' | 'not_found' | 'session_ended'>;
  /** Returns false, changing nothing, when the current session has ended. */
  removeOthers(userId: string, current: TokenDigest, signal: AbortSignal): Promise<boolean>;
}
