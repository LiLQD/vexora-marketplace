import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../../shared/errors/app-error.js';
import { parseFlatObject } from '../../../../shared/http/json-body.js';
import { vnd } from '../../../../shared/money/vnd.js';
import type { Debt, PaymentProvider, Report } from '../../domain/payment.js';
import type { Bank, Payout } from '../../domain/wallet.js';

/** The one account that the simulated bank does not know, to try out a rejection. */
export const UNKNOWN_ACCOUNT = '0000000000';

/** Older messages are refused, so that a stolen one cannot be sent again later. */
const TOLERANCE_SECONDS = 300;

const hmac = (secret: string, time: string, body: Uint8Array) =>
  createHmac('sha256', secret).update(`${time}.`).update(body).digest();

/** The header that the provider sends with a message. */
export const signatureOf = (secret: string, body: Uint8Array, now = Date.now()): string => {
  const time = String(Math.floor(now / 1000));
  return `t=${time},v1=${hmac(secret, time, body).toString('hex')}`;
};

/**
 * Stands in for a bank or wallet. It is no part of the API: `make pay` plays its
 * role, and signs its messages with the shared secret like a real one would.
 */
export class SimulatedProvider implements PaymentProvider, Bank {
  constructor(private readonly secret: string | undefined) {}

  read(body: Uint8Array, signature = ''): Report {
    // The signature covers the exact bytes, so it is checked before they are parsed.
    if (!this.isGenuine(body, signature)) {
      const message = 'The signature is missing, wrong, or too old';
      throw new AppError('unauthenticated', 'invalid_signature', message);
    }
    const names = ['payment_id', 'transaction_id', 'status'];
    const { payment_id, transaction_id, status, amount } =
      parseFlatObject(body, names, [], ['amount']) ?? {};
    if (
      typeof payment_id !== 'string' ||
      typeof transaction_id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(transaction_id) ||
      (status !== 'succeeded' && status !== 'failed') ||
      typeof amount !== 'number' ||
      amount <= 0
    ) {
      const message =
        'Expected one JSON object with payment_id, transaction_id, a status of succeeded or failed, and a whole amount above zero';
      throw new AppError('bad_request', 'invalid_json', message);
    }
    return {
      paymentId: payment_id,
      transactionId: transaction_id,
      outcome: status,
      amount: vnd(amount),
    };
  }

  /**
   * Accepts every refund at once, because there is no real money. A real provider
   * gets the payment's ID as the key that makes a repeated request harmless.
   */
  async refund(_debt: Debt, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
  }

  /** Like refund(). A real bank gets the withdrawal's ID as the key. */
  async payOut({ account }: Payout, signal: AbortSignal): Promise<'paid' | 'rejected'> {
    signal.throwIfAborted();
    return account.accountNumber === UNKNOWN_ACCOUNT ? 'rejected' : 'paid';
  }

  private isGenuine(body: Uint8Array, signature: string): boolean {
    const [, time, given] = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(signature) ?? [];
    if (!this.secret || !time || !given) return false;
    const age = Math.abs(Date.now() / 1000 - Number(time));
    const isEqual = timingSafeEqual(hmac(this.secret, time, body), Buffer.from(given, 'hex'));
    return isEqual && age <= TOLERANCE_SECONDS;
  }
}
