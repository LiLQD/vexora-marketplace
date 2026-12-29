import type { Orders, PaymentProvider, PaymentRepository } from '../domain/payment.js';
import { decideRefund } from './decide-refund.js';
import { settlePayment } from './settle-payment.js';

const BATCH = 100;

export type PaymentCleanupResult = {
  /** Money that arrived, but whose order was never told. */
  settled: number;
  /** Requests for a refund that were never answered. */
  decided: number;
  /** Money that went back. */
  refunded: number;
  failures: unknown[];
  /** Whether more may be waiting. */
  more: boolean;
};

/**
 * Finishes what a request left halfway, and returns money. Every step can be
 * repeated, so several processes can do this at once.
 */
export class CleanUpPayments {
  constructor(
    private readonly payments: Pick<
      PaymentRepository,
      'findUnfinished' | 'settle' | 'decideRefund' | 'markRefunded'
    >,
    private readonly orders: Pick<Orders, 'confirm' | 'refund'>,
    private readonly provider: Pick<PaymentProvider, 'refund'>,
  ) {}

  /** Handles one batch. Stops between or during payments when `stop` is aborted. */
  async run(stop: AbortSignal): Promise<PaymentCleanupResult> {
    const soon = () => AbortSignal.any([stop, AbortSignal.timeout(5_000)]);
    const { received, refunding, owed } = await this.payments.findUnfinished(BATCH, soon());
    const failures: unknown[] = [];
    /** One payment that fails must not keep the others waiting. Returns how many worked. */
    const each = async <T>(all: T[], work: (one: T, signal: AbortSignal) => Promise<unknown>) => {
      let done = 0;
      for (const one of all) {
        if (stop.aborted) break;
        try {
          await work(one, soon());
          done++;
        } catch (error) {
          if (!stop.aborted) failures.push(error);
        }
      }
      return done;
    };

    const settled = await each(received, (payment, signal) =>
      settlePayment(this.payments, this.orders, payment, signal),
    );
    const decided = await each(refunding, (payment, signal) =>
      decideRefund(this.payments, this.orders, payment, signal),
    );
    const refunded = await each(owed, async (debt, signal) => {
      // If the process stops in between, the provider recognizes the repeated request.
      await this.provider.refund(debt, signal);
      await this.payments.markRefunded(debt.paymentId, signal);
    });
    const isFull = [received, refunding, owed].some(({ length }) => length === BATCH);
    // After a failure the same payments would come back at once.
    return { settled, decided, refunded, failures, more: isFull && failures.length === 0 };
  }
}
