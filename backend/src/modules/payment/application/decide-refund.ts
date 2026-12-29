import type { Orders, Payment, PaymentRepository } from '../domain/payment.js';

/**
 * Asks the order whether a requested refund is still possible, and records the
 * answer. Can be repeated.
 */
export async function decideRefund(
  payments: Pick<PaymentRepository, 'decideRefund'>,
  orders: Pick<Orders, 'refund'>,
  { id, orderId, refundBy }: Payment,
  signal: AbortSignal,
): Promise<'refunded' | 'refused'> {
  if (!refundBy) throw new Error('nobody asked for this refund');
  const outcome = await orders.refund(orderId, refundBy, signal);
  const status = outcome === 'refunded' ? 'refund_due' : 'paid';
  await payments.decideRefund(id, refundBy, status, signal);
  return outcome;
}
