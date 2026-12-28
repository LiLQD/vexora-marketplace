import type {
  EmailTokenDelivery,
  EmailTokenRepository,
  EmailTokenSender,
} from '../domain/email-token.js';
import { newToken, type TokenDigest } from '../domain/token.js';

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

    await deliverToken(this.tokens, digest, () => this.sender.send(email, token, signal));
  }
}

export class RequestVerification extends RequestEmailToken {}
export class RequestPasswordReset extends RequestEmailToken {}

/** Sends a reserved token after its reservation commits, so no database lock is held meanwhile. */
export async function deliverToken(
  tokens: EmailTokenDelivery,
  digest: TokenDigest,
  send: () => Promise<void>,
): Promise<void> {
  const sent = await succeeds(send);
  // Bookkeeping has its own limit: it must run even when the time for sending is used up.
  const finished = await succeeds(() =>
    tokens.finishDelivery(digest, sent, AbortSignal.timeout(500)),
  );
  if (!sent) throw new EmailTokenFailure(finished ? 'delivery' : 'delivery_and_finish');
  if (!finished) throw new EmailTokenFailure('finish');
}

async function succeeds(work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
}
