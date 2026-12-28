import { newToken } from '../domain/token.js';
import type { VerificationRepository, VerificationSender } from '../domain/verification.js';

export type VerificationStage = 'reserve' | 'delivery' | 'finish' | 'delivery_and_finish';

/** Names the failed stage only: provider errors may contain credentials or tokens. */
export class VerificationFailure extends Error {
  constructor(readonly stage: VerificationStage) {
    super(`email verification failed at stage: ${stage}`);
    this.name = 'VerificationFailure';
  }
}

export class RequestVerification {
  constructor(
    private readonly verifications: VerificationRepository,
    private readonly sender: VerificationSender,
  ) {}

  /** Expects a canonical email. Resolves without sending when it is not eligible. */
  async execute(email: string, signal: AbortSignal): Promise<void> {
    const { token, digest } = newToken();
    let reserved: boolean;
    try {
      reserved = await this.verifications.reserve(email, digest, signal);
    } catch {
      throw new VerificationFailure('reserve');
    }
    if (!reserved) return;

    // Sent after the reservation commits, so no database lock is held meanwhile.
    const sent = await succeeds(() => this.sender.send(email, token, signal));
    // Bookkeeping has its own limit: it must run even when the time for sending is used up.
    const finished = await succeeds(() =>
      this.verifications.finishDelivery(digest, sent, AbortSignal.timeout(500)),
    );
    if (!sent) throw new VerificationFailure(finished ? 'delivery' : 'delivery_and_finish');
    if (!finished) throw new VerificationFailure('finish');
  }
}

async function succeeds(work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
}
