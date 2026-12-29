import { AppError } from '../../../shared/errors/app-error.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type { Orders, PaymentProvider, PaymentRepository } from '../domain/payment.js';
import { settlePayment } from './settle-payment.js';
import { paymentNotFound } from './view-payments.js';

/** Handles a message from the payment provider, which may arrive late, twice, or out of order. */
export class ReceivePayment {
  constructor(
    private readonly provider: Pick<PaymentProvider, 'read'>,
    private readonly payments: Pick<PaymentRepository, 'record' | 'settle'>,
    private readonly orders: Pick<Orders, 'confirm'>,
  ) {}

  /** If the order cannot be told now, the provider sends the message again, or the cleanup does it. */
  async receive(
    body: Uint8Array,
    signature: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const report = this.provider.read(body, signature);
    // Saved before anything else happens, so that money is never forgotten.
    const payment = isUuid(report.paymentId)
      ? await this.payments.record(report, signal)
      : undefined;
    if (!payment) throw paymentNotFound();
    if (payment === 'transaction_conflict') {
      const message = 'The transaction does not match what was reported before';
      throw new AppError('conflict', 'transaction_conflict', message);
    }
    if (payment.status === 'received') {
      await settlePayment(this.payments, this.orders, payment, signal);
    }
  }
}
