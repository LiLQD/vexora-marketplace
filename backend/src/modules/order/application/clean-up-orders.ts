import type { Stock } from '../domain/checkout.js';
import type { OrderRepository } from '../domain/order.js';
import { discardOrder, returnStock } from './return-stock.js';
import { shipStock } from './ship-stock.js';

const BATCH = 100;

export type CleanupResult = {
  /** Unpaid orders whose time was up. */
  expired: number;
  /** Orders that never held their stock, or whose request never came back. */
  removed: number;
  /** Cancelled or refunded orders whose stock was still held. */
  released: number;
  /** Shipped orders whose items still counted as stock. */
  shipped: number;
  /** Delivered orders that the buyer never confirmed. */
  completed: number;
  failures: unknown[];
  /** Whether more may be waiting. */
  more: boolean;
};

/**
 * Makes sure that no order holds stock or waits for its buyer forever. Every step can
 * be repeated, and is decided by the state of the order, so several processes can do
 * this at once.
 */
export class CleanUpOrders {
  constructor(
    private readonly orders: Pick<
      OrderRepository,
      | 'findStale'
      | 'cancel'
      | 'moveTo'
      | 'deleteAbandoned'
      | 'markStockReleased'
      | 'markStockShipped'
    >,
    private readonly stock: Pick<Stock, 'release' | 'ship'>,
  ) {}

  /** Handles one batch. Stops between or during orders when `stop` is aborted. */
  async run(stop: AbortSignal): Promise<CleanupResult> {
    const soon = () => AbortSignal.any([stop, AbortSignal.timeout(5_000)]);
    const stale = await this.orders.findStale(BATCH, soon());
    const { overdue, unfinished, unreleased, unshipped, unconfirmed } = stale;
    const failures: unknown[] = [];
    /** One order that fails must not keep the others waiting. Returns how many were changed. */
    const each = async (
      ids: string[],
      work: (id: string, signal: AbortSignal) => Promise<boolean>,
    ) => {
      let changed = 0;
      for (const id of ids) {
        if (stop.aborted) break;
        try {
          if (await work(id, soon())) changed++;
        } catch (error) {
          if (!stop.aborted) failures.push(error);
        }
      }
      return changed;
    };

    const expired = await each(overdue, async (id, signal) => {
      // It may have been paid since it was found.
      if ((await this.orders.cancel(id, 'expired', signal)) !== 'cancelled') return false;
      await returnStock(this.orders, this.stock, id, signal);
      return true;
    });
    const removed = await each(unfinished, async (id, signal) => {
      // Its request may have come back, and finished it.
      if ((await this.orders.moveTo(id, 'abandoned', signal)) !== 'abandoned') return false;
      await discardOrder(this.orders, this.stock, id, signal);
      return true;
    });
    const released = await each(unreleased, async (id, signal) => {
      await returnStock(this.orders, this.stock, id, signal);
      return true;
    });
    const shipped = await each(unshipped, async (id, signal) => {
      await shipStock(this.orders, this.stock, id, signal);
      return true;
    });
    const completed = await each(
      unconfirmed,
      async (id, signal) => (await this.orders.moveTo(id, 'completed', signal)) === 'completed',
    );
    const isFull = Object.values(stale).some(({ length }) => length === BATCH);
    // After a failure the same orders would come back at once.
    const more = isFull && failures.length === 0;
    return { expired, removed, released, shipped, completed, failures, more };
  }
}
