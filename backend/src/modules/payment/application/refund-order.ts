import { AppError } from '../../../shared/errors/app-error.js';
import type { Orders, Payment, PaymentRepository, Requester } from '../domain/payment.js';
import { decideRefund } from './decide-refund.js';
import { settlePayment } from './settle-payment.js';

/** Telling the order of its money, a refused request of the other side, and the own request. */
const MAX_STEPS = 4;

/**
 * Buyers and sellers end a paid order. The money itself goes back a moment later:
 * the cleanup is the only place that sends it.
 */
export class RefundOrder {
  constructor(
    private readonly payments: Pick<PaymentRepository, 'requestRefund' | 'decideRefund' | 'settle'>,
    private readonly orders: Pick<Orders, 'find' | 'findSold' | 'refund' | 'confirm'>,
  ) {}

  async byBuyer(buyerId: string, orderId: string, signal: AbortSignal): Promise<Payment> {
    const { id } = await this.orders.find(buyerId, orderId, signal);
    return this.refund(id, 'buyer', signal);
  }

  async bySeller(sellerId: string, orderId: string, signal: AbortSignal): Promise<Payment> {
    const { id } = await this.orders.findSold(sellerId, orderId, signal);
    return this.refund(id, 'seller', signal);
  }

  /** Can be repeated. If the process stops halfway, the cleanup continues. */
  private async refund(orderId: string, by: Requester, signal: AbortSignal): Promise<Payment> {
    for (let step = 0; step < MAX_STEPS; step++) {
      const payment = await this.payments.requestRefund(orderId, by, signal);
      if (!payment) throw notRefundable();
      if (payment.status === 'received') {
        await settlePayment(this.payments, this.orders, payment, signal);
      } else if (payment.status === 'refunding') {
        const outcome = await decideRefund(this.payments, this.orders, payment, signal);
        // A refused buyer says nothing about the seller, who can refund for longer.
        if (outcome === 'refused' && payment.refundBy === by) throw notRefundable();
      } else {
        return payment;
      }
    }
    throw new Error('a refund did not come to an end');
  }
}

const notRefundable = () =>
  new AppError('conflict', 'order_not_refundable', 'The order cannot be refunded now');
