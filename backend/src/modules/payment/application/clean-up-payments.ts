import type { Orders, PaymentRepository } from '../domain/payment.js';
import { settlePayment } from './settle-payment.js';

const BATCH = 100;

/** Finishes payments whose money arrived, but whose order was never told. */
export class CleanUpPayments {
  constructor(
    private readonly payments: Pick<PaymentRepository, 'findUnsettled' | 'settle'>,
    private readonly orders: Pick<Orders, 'confirm'>,
  ) {}

  /** Handles one batch. Stops between or during payments when `stop` is aborted. */
  async run(stop: AbortSignal): Promise<{ settled: number; failures: unknown[]; more: boolean }> {
    const soon = () => AbortSignal.any([stop, AbortSignal.timeout(5_000)]);
    const unsettled = await this.payments.findUnsettled(BATCH, soon());
    const failures: unknown[] = [];
    let settled = 0;
    for (const payment of unsettled) {
      if (stop.aborted) break;
      try {
        await settlePayment(this.payments, this.orders, payment, soon());
        settled++;
      } catch (error) {
        // One payment that fails must not keep the others waiting.
        if (!stop.aborted) failures.push(error);
      }
    }
    // After a failure the same payments would come back at once.
    return { settled, failures, more: unsettled.length === BATCH && failures.length === 0 };
  }
}
