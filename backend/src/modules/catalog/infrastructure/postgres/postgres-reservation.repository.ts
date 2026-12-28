import { and, eq, inArray, sql } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type {
  ReservationItem,
  ReservationRepository,
  ReserveOutcome,
} from '../../domain/reservation.js';
import { lockedStock, products, reservationItems, reservations, stock } from './schema.js';

const now = sql`statement_timestamp()`;

/**
 * Every operation locks the reservation first and then the stock rows in the order
 * of their product IDs, so operations wait for each other but never in a circle.
 */
export class PostgresReservationRepository implements ReservationRepository {
  constructor(private readonly database: Database) {}

  async reserve(orderId: string, items: readonly ReservationItem[], signal: AbortSignal) {
    return this.translated('reserve stock', () =>
      this.database.transaction(signal, async (tx): Promise<ReserveOutcome> => {
        if (!(await claim(tx, orderId, 'reserved'))) {
          if ((await lockReservation(tx, orderId)) !== 'reserved') return 'order_closed';
          return (await holds(tx, orderId, items)) ? 'reserved' : 'order_changed';
        }
        const ids = items.map(({ productId }) => productId);
        const found = await lockStock(tx, ids);
        const short = items.flatMap(({ productId, quantity }) => {
          const row = found.find((candidate) => candidate.productId === productId);
          const available = row?.status === 'published' ? row.quantity - row.reserved : 0;
          return available < quantity ? [{ productId, available }] : [];
        });
        if (short.length > 0) {
          // The order may try again, for example with fewer items.
          await tx.delete(reservations).where(eq(reservations.orderId, orderId));
          return { short };
        }
        await tx.insert(reservationItems).values(items.map((item) => ({ ...item, orderId })));
        await changeStock(tx, orderId, {
          reserved: sql`${stock.reserved} + ${reservationItems.quantity}`,
        });
        return 'reserved';
      }),
    );
  }

  async release(orderId: string, signal: AbortSignal) {
    return this.translated('release stock', () =>
      this.database.transaction(signal, async (tx) => {
        // Recorded even without a reservation, so one that arrives late finds the order closed.
        if (await claim(tx, orderId, 'released')) return 'released';
        const status = await lockReservation(tx, orderId);
        if (status === 'shipped') return 'already_shipped';
        if (status === 'reserved') {
          await lockStock(tx, await productsOf(tx, orderId));
          await changeStock(tx, orderId, {
            reserved: sql`${stock.reserved} - ${reservationItems.quantity}`,
          });
          await close(tx, orderId, 'released');
        }
        return 'released';
      }),
    );
  }

  async ship(orderId: string, signal: AbortSignal) {
    return this.translated('ship stock', () =>
      this.database.transaction(signal, async (tx) => {
        const status = await lockReservation(tx, orderId);
        if (status === 'shipped') return 'shipped';
        if (status !== 'reserved') return 'not_reserved';
        await lockStock(tx, await productsOf(tx, orderId));
        await changeStock(tx, orderId, {
          quantity: sql`${stock.quantity} - ${reservationItems.quantity}`,
          reserved: sql`${stock.reserved} - ${reservationItems.quantity}`,
        });
        await close(tx, orderId, 'shipped');
        return 'shipped';
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Stock is temporarily unavailable');
    }
  }
}

/** Returns whether this is the first time the order appears. Waits for a simultaneous attempt. */
async function claim(
  tx: Transaction,
  orderId: string,
  status: 'reserved' | 'released',
): Promise<boolean> {
  const added = await tx
    .insert(reservations)
    .values({ orderId, status, createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .returning({ orderId: reservations.orderId });
  return added.length === 1;
}

async function lockReservation(tx: Transaction, orderId: string) {
  const [found] = await tx
    .select({ status: reservations.status })
    .from(reservations)
    .where(eq(reservations.orderId, orderId))
    .for('update');
  return found?.status;
}

async function lockStock(tx: Transaction, productIds: string[]) {
  return tx
    .select({
      productId: lockedStock.productId,
      quantity: lockedStock.quantity,
      reserved: lockedStock.reserved,
      status: products.status,
    })
    .from(lockedStock)
    .innerJoin(products, eq(products.id, lockedStock.productId))
    .where(inArray(lockedStock.productId, productIds))
    .orderBy(lockedStock.productId)
    .for('update', { of: lockedStock });
}

async function productsOf(tx: Transaction, orderId: string): Promise<string[]> {
  const items = await tx
    .select({ productId: reservationItems.productId })
    .from(reservationItems)
    .where(eq(reservationItems.orderId, orderId));
  return items.map(({ productId }) => productId);
}

async function holds(tx: Transaction, orderId: string, items: readonly ReservationItem[]) {
  const held = await tx
    .select({ productId: reservationItems.productId, quantity: reservationItems.quantity })
    .from(reservationItems)
    .where(eq(reservationItems.orderId, orderId));
  return (
    held.length === items.length &&
    items.every(({ productId, quantity }) =>
      held.some((item) => item.productId === productId && item.quantity === quantity),
    )
  );
}

/** Applies a change to the stock of every item of the order. Expects locked stock rows. */
async function changeStock(
  tx: Transaction,
  orderId: string,
  change: Partial<Record<'quantity' | 'reserved', ReturnType<typeof sql>>>,
): Promise<void> {
  await tx
    .update(stock)
    .set(change)
    .from(reservationItems)
    .where(
      and(eq(reservationItems.orderId, orderId), eq(reservationItems.productId, stock.productId)),
    );
}

async function close(tx: Transaction, orderId: string, status: 'released' | 'shipped') {
  await tx
    .update(reservations)
    .set({ status, updatedAt: now })
    .where(eq(reservations.orderId, orderId));
}
