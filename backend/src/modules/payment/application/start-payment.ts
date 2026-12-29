import { AppError } from '../../../shared/errors/app-error.js';
import type { Orders, Payment, PaymentRepository } from '../domain/payment.js';

export class StartPayment {
  constructor(
    private readonly payments: Pick<PaymentRepository, 'findByKey' | 'start'>,
    private readonly orders: Pick<Orders, 'find'>,
  ) {}

  /** Can be repeated with the same key. The amount always comes from the order. */
  async start(
    buyerId: string,
    { key = '', orderId = '' }: { key?: string | undefined; orderId?: string | undefined },
    signal: AbortSignal,
  ): Promise<Payment> {
    const fields = {
      ...(!/^[A-Za-z0-9_-]{16,64}$/.test(key) && {
        idempotency_key:
          'the Idempotency-Key header must be 16 to 64 letters, digits, hyphens, or underscores',
      }),
      ...(orderId === '' && { order_id: 'is required' }),
    };
    if (Object.keys(fields).length > 0) {
      throw new AppError('validation', 'validation_failed', 'Invalid payment fields', { fields });
    }
    const earlier = await this.payments.findByKey(buyerId, key, signal);
    if (earlier) {
      if (earlier.orderId === orderId.toLowerCase()) return earlier;
      const message = 'This Idempotency-Key was used for the payment of another order';
      throw new AppError('conflict', 'idempotency_key_reused', message);
    }
    const order = await this.orders.find(buyerId, orderId, signal);
    if (!order.isPayable) {
      const message = 'The order is already paid or cancelled, or its time to pay is over';
      throw new AppError('conflict', 'order_not_payable', message);
    }
    return this.payments.start(buyerId, key, order, signal);
  }
}
