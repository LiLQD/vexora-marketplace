import { Batch } from '../../../shared/schedule/batch.js';
import type { Bank, Earnings, WalletRepository } from '../domain/wallet.js';

const BATCH = 100;

export type WalletCleanupResult = {
  /** Completed orders whose money is now in the seller's wallet. */
  credited: number;
  /** Completed orders without a payment. That should never happen. */
  unpaid: number;
  /** Withdrawals that the bank paid or rejected. */
  withdrawn: number;
  failures: unknown[];
  /** Whether more may be waiting. */
  more: boolean;
};

/**
 * Pays sellers for completed orders, and sends withdrawals to the bank. Every step
 * can be repeated, so several processes can do this at once.
 */
export class CleanUpWallets {
  constructor(
    private readonly wallets: Pick<WalletRepository, 'credit' | 'findPayouts' | 'finish'>,
    private readonly earnings: Earnings,
    private readonly bank: Bank,
  ) {}

  /** Handles one batch. Stops between or during items when `stop` is aborted. */
  async run(stop: AbortSignal): Promise<WalletCleanupResult> {
    const batch = new Batch(stop);
    const earned = await this.earnings.findEarned(BATCH, batch.soon());
    const payouts = await this.wallets.findPayouts(BATCH, batch.soon());
    let [unpaid, waiting] = [0, 0];

    const credited = await batch.each(earned, async (order, signal) => {
      const outcome = await this.wallets.credit(order, signal);
      if (outcome === 'waiting') {
        waiting++;
        return false;
      }
      // The order remembers it, so a crash before this only repeats the credit.
      await this.earnings.markCredited(order.id, signal);
      if (outcome === 'unpaid') unpaid++;
      return outcome === 'credited';
    });
    const withdrawn = await batch.each(payouts, async (payout, signal) => {
      // If the process stops in between, the bank recognizes the repeated request.
      const outcome = await this.bank.payOut(payout, signal);
      await this.wallets.finish(payout.id, outcome, signal);
    });
    const isFull = [earned, payouts].some(({ length }) => length === BATCH);
    // After a failure, or while some wait, the same ones would come back at once.
    const more = isFull && batch.failures.length === 0 && waiting === 0;
    return { credited, unpaid, withdrawn, failures: batch.failures, more };
  }
}
