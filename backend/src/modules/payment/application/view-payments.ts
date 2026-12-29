import { AppError } from '../../../shared/errors/app-error.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type { Payment, PaymentRepository } from '../domain/payment.js';

export class ViewPayments {
  constructor(private readonly payments: Pick<PaymentRepository, 'find'>) {}

  /** A payment of someone else looks like one that does not exist. */
  async find(buyerId: string, paymentId: string, signal: AbortSignal): Promise<Payment> {
    const payment = isUuid(paymentId)
      ? await this.payments.find(buyerId, paymentId, signal)
      : undefined;
    if (!payment) throw paymentNotFound();
    return payment;
  }
}

export const paymentNotFound = () =>
  new AppError('not_found', 'payment_not_found', 'Payment not found');
