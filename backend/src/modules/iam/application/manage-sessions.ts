import { AppError } from '../../../shared/errors/app-error.js';
import type { SessionListRepository, SessionSummary } from '../domain/session-list.js';
import { type TokenDigest, tokenDigest } from '../domain/token.js';
import { sessionEnded } from './current-password.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Lets users see and end their own sessions. `secret` belongs to the session that asks. */
export class ManageSessions {
  constructor(private readonly sessions: SessionListRepository) {}

  async list(userId: string, secret: string, signal: AbortSignal): Promise<SessionSummary[]> {
    return this.sessions.list(userId, digestOf(secret), signal);
  }

  /** Returns whether the session that asked was the one that ended. */
  async end(userId: string, secret: string, id: string, signal: AbortSignal): Promise<boolean> {
    const current = digestOf(secret);
    if (!UUID.test(id)) throw notFound();
    const outcome = await this.sessions.removeOne(userId, current, id, signal);
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'not_found') throw notFound();
    return outcome === 'removed_current';
  }

  async endOthers(userId: string, secret: string, signal: AbortSignal): Promise<void> {
    if (!(await this.sessions.removeOthers(userId, digestOf(secret), signal))) throw sessionEnded();
  }
}

function digestOf(secret: string): TokenDigest {
  const digest = tokenDigest(secret);
  if (!digest) throw sessionEnded();
  return digest;
}

/** The same for malformed, unknown, and ended sessions, and for those of other users. */
function notFound(): AppError {
  return new AppError('not_found', 'session_not_found', 'Session not found');
}
