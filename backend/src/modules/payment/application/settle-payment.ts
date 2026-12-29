import type { Orders, Payment, PaymentRepository } from '../domain/payment.js';

/**
 * Tells the order that its money is here, and records what became of it. Can be
 * repeated. The order decides under its own lock whether it was cancelled first.
 */
export async function settlePayment(
  payments: Pick<PaymentRepository, 'settle'>,
  orders: Pick<Orders, 'confirm'>,
  { id, orderId }: Payment,
  signal: AbortSignal,
): Promise<void> {
  const outcome = await orders.confirm(orderId, signal);
  await payments.settle(id, outcome === 'confirmed' ? 'paid' : 'refund_due', signal);
}
