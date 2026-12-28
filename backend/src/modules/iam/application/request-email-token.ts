import type { EmailTokenRepository, EmailTokenSender } from '../domain/email-token.js';
import { newToken } from '../domain/token.js';

export type EmailTokenStage = 'reserve' | 'delivery' | 'finish' | 'delivery_and_finish';

/** Names the failed stage only: provider errors may contain credentials or tokens. */
export class EmailTokenFailure extends Error {
  constructor(readonly stage: EmailTokenStage) {
    super(`email token request failed at stage: ${stage}`);
    this.name = 'EmailTokenFailure';
  }
}

/** Issues a token and emails it. Verification and recovery differ only in what they pass in. */
export class RequestEmailToken {
  constructor(
    private readonly tokens: EmailTokenRepository,
    private readonly sender: EmailTokenSender,
  ) {}

  /** Expects a canonical email. Resolves without sending when it is not eligible. */
  async execute(email: string, signal: AbortSignal): Promise<void> {
    const { token, digest } = newToken();
    let reserved: boolean;
    try {
      reserved = await this.tokens.reserve(email, digest, signal);
    } catch {
      throw new EmailTokenFailure('reserve');
    }
    if (!reserved) return;

    // Sent after the reservation commits, so no database lock is held meanwhile.
    const sent = await succeeds(() => this.sender.send(email, token, signal));
    // Bookkeeping has its own limit: it must run even when the time for sending is used up.
    const finished = await succeeds(() =>
      this.tokens.finishDelivery(digest, sent, AbortSignal.timeout(500)),
    );
    if (!sent) throw new EmailTokenFailure(finished ? 'delivery' : 'delivery_and_finish');
    if (!finished) throw new EmailTokenFailure('finish');
  }
}

export class RequestVerification extends RequestEmailToken {}
export class RequestPasswordReset extends RequestEmailToken {}

async function succeeds(work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
}
