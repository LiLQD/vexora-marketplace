import type { SessionRepository } from '../domain/session.js';
import { tokenDigest } from '../domain/token.js';

export class LogOut {
  constructor(private readonly sessions: SessionRepository) {}

  /** Succeeds when the session has already ended. */
  async execute(secret: string, signal: AbortSignal): Promise<void> {
    const digest = tokenDigest(secret);
    if (digest) await this.sessions.remove(digest, signal);
  }
}
