import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import {
  type CancelReason,
  CONFIRMATION_DAYS,
  type Order,
  type OrderDraft,
  type OrderRepository,
  type OrderSummary,
  PAYMENT_MINUTES,
  type SavedOrder,
  type StaleOrders,
  UNFINISHED_MINUTES,
} from '../../domain/order.js';
import {
  canMove,
  canRefund,
  isPlaced,
  type OrderState,
  type OrderStatus,
  type RefundReason,
  SHOP_STATUSES,
  type ShopStatus,
} from '../../domain/order-status.js';
import { items, orders } from './schema.js';

const now = sql`statement_timestamp()`;
// Written out rather than sent as parameters, so that the partial indexes always match.
const isVisible = sql`${orders.status} NOT IN ('placing', 'abandoned')`;
const isUnreleased = sql`${orders.status} IN ('cancelled', 'refunded')
  AND ${orders.stockReleasedAt} IS NULL`;
const isUnshipped = sql`${orders.status} IN ('shipping', 'delivered', 'completed')
  AND ${orders.stockShippedAt} IS NULL`;
const isUncredited = sql`${orders.status} = 'completed' AND ${orders.sellerCreditedAt} IS NULL`;
const summary = {
  id: orders.id,
  shop: { id: orders.shopId, name: orders.shopName, slug: orders.shopSlug },
  total: orders.total,
  createdAt: orders.createdAt,
  expiresAt: orders.expiresAt,
  completesAt: orders.completesAt,
  cancelReason: orders.cancelReason,
  refundReason: orders.refundReason,
};

export class PostgresOrderRepository implements OrderRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(items).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Order schema unavailable; run make migrate', { cause });
    }
  }

  async findByKey(buyerId: string, key: string, signal: AbortSignal) {
    return this.translated('find order by key', () =>
      this.database.transaction(signal, (tx) => read(tx, hasKey(buyerId, key))),
    );
  }

  async create(
    buyerId: string,
    key: string,
    { shop, items: ordered, total, recipient }: OrderDraft,
    signal: AbortSignal,
  ) {
    return this.translated('create order', () =>
      this.database.transaction(signal, async (tx) => {
        // Waits for a simultaneous request with the same key.
        const [added] = await tx
          .insert(orders)
          .values({
            buyerId,
            idempotencyKey: key,
            status: 'placing',
            shopId: shop.id,
            shopName: shop.name,
            shopSlug: shop.slug,
            recipientName: recipient.name,
            recipientPhone: recipient.phone,
            recipientAddress: recipient.address,
            total,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: [orders.buyerId, orders.idempotencyKey] })
          .returning({ id: orders.id });
        if (added) {
          const rows = ordered.map((item, position) => ({ ...item, position, orderId: added.id }));
          await tx.insert(items).values(rows);
        }
        return read(tx, hasKey(buyerId, key));
      }),
    );
  }

  async moveTo(
    orderId: string,
    to: Exclude<OrderState, 'cancelled' | 'refunded'>,
    signal: AbortSignal,
  ) {
    const details = {
      ...(to === 'pending_payment' && {
        expiresAt: sql`${now} + make_interval(mins => ${PAYMENT_MINUTES})`,
      }),
      ...(to === 'delivered' && {
        completesAt: sql`${now} + make_interval(days => ${CONFIRMATION_DAYS})`,
      }),
    };
    return this.change(orderId, to, details, signal);
  }

  async cancel(orderId: string, cancelReason: CancelReason, signal: AbortSignal) {
    return this.change(orderId, 'cancelled', { cancelReason }, signal);
  }

  async refund(orderId: string, refundReason: RefundReason, signal: AbortSignal) {
    const isAllowed = (from: OrderState) => canRefund(from, refundReason);
    return this.change(orderId, 'refunded', { refundReason }, signal, isAllowed);
  }

  private async change(
    orderId: string,
    to: OrderState,
    details: {
      expiresAt?: SQL;
      completesAt?: SQL;
      cancelReason?: CancelReason;
      refundReason?: RefundReason;
    },
    signal: AbortSignal,
    isAllowed = (from: OrderState) => canMove(from, to),
  ): Promise<OrderState | undefined> {
    return this.translated('change order state', () =>
      this.database.transaction(signal, async (tx) => {
        const [found] = await tx
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update');
        if (!found || !isAllowed(found.status)) return found?.status;
        await tx
          .update(orders)
          .set({ ...details, status: to, updatedAt: now })
          .where(eq(orders.id, orderId));
        return to;
      }),
    );
  }

  async markStockReleased(orderId: string, signal: AbortSignal) {
    await this.translated('mark stock released', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .update(orders)
          .set({ stockReleasedAt: now })
          .where(and(eq(orders.id, orderId), isUnreleased)),
      ),
    );
  }

  async markStockShipped(orderId: string, signal: AbortSignal) {
    await this.translated('mark stock shipped', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .update(orders)
          .set({ stockShippedAt: now })
          .where(and(eq(orders.id, orderId), isUnshipped)),
      ),
    );
  }

  async findUncredited(limit: number, signal: AbortSignal) {
    return this.translated('find uncredited orders', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ id: orders.id, shopId: orders.shopId })
          .from(orders)
          .where(isUncredited)
          .orderBy(orders.updatedAt)
          .limit(limit),
      ),
    );
  }

  async markCredited(orderId: string, signal: AbortSignal) {
    await this.translated('mark order credited', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .update(orders)
          .set({ sellerCreditedAt: now })
          .where(and(eq(orders.id, orderId), isUncredited)),
      ),
    );
  }

  async findStale(limit: number, signal: AbortSignal): Promise<StaleOrders> {
    return this.translated('find stale orders', () =>
      this.database.transaction(signal, async (tx) => {
        const oldest = async (condition: SQL, time: PgColumn) => {
          const found = await tx
            .select({ id: orders.id })
            .from(orders)
            .where(condition)
            .orderBy(time)
            .limit(limit);
          return found.map(({ id }) => id);
        };
        return {
          overdue: await oldest(
            sql`${orders.status} = 'pending_payment' AND ${orders.expiresAt} <= ${now}`,
            orders.expiresAt,
          ),
          unfinished: await oldest(
            sql`${orders.status} IN ('placing', 'abandoned')
              AND ${orders.createdAt} <= ${now} - make_interval(mins => ${UNFINISHED_MINUTES})`,
            orders.createdAt,
          ),
          unreleased: await oldest(isUnreleased, orders.updatedAt),
          unshipped: await oldest(isUnshipped, orders.updatedAt),
          unconfirmed: await oldest(
            sql`${orders.status} = 'delivered' AND ${orders.completesAt} <= ${now}`,
            orders.completesAt,
          ),
        };
      }),
    );
  }

  async deleteAbandoned(orderId: string, signal: AbortSignal) {
    await this.translated('delete abandoned order', () =>
      this.database.transaction(signal, async (tx) => {
        const [found] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.status, 'abandoned')))
          .for('update');
        if (!found) return;
        await tx.delete(items).where(eq(items.orderId, orderId));
        await tx.delete(orders).where(eq(orders.id, orderId));
      }),
    );
  }

  async list(buyerId: string, after: Position | undefined, limit: number, signal: AbortSignal) {
    return this.page(and(isVisible, eq(orders.buyerId, buyerId)), after, limit, signal);
  }

  async listForShop(
    shopId: string,
    status: ShopStatus,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ) {
    const isListed = and(eq(orders.shopId, shopId), eq(orders.status, status));
    return this.page(isListed, after, limit, signal);
  }

  /** Expects a condition that leaves out unfinished orders. */
  private async page(
    condition: SQL | undefined,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ) {
    const isBehind =
      after && sql`(${orders.createdAt}, ${orders.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list orders', () =>
      this.database.transaction(signal, (tx): Promise<OrderSummary[]> =>
        tx
          .select({ ...summary, status: sql<OrderStatus>`${orders.status}` })
          .from(orders)
          .where(and(condition, isBehind))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(limit),
      ),
    );
  }

  async find(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order | undefined> {
    return this.findPlaced(and(eq(orders.id, orderId), eq(orders.buyerId, buyerId)), signal);
  }

  async hasCompleted(buyerId: string, productId: string, signal: AbortSignal) {
    return this.translated('find completed purchase', async () => {
      const found = await this.database.transaction(signal, (tx) =>
        tx
          .select({ id: orders.id })
          .from(orders)
          .innerJoin(items, eq(items.orderId, orders.id))
          .where(
            and(
              isVisible,
              eq(orders.buyerId, buyerId),
              eq(orders.status, 'completed'),
              eq(items.productId, productId),
            ),
          )
          .limit(1),
      );
      return found.length > 0;
    });
  }

  async findForShop(shopId: string, orderId: string, signal: AbortSignal) {
    const isShown = inArray(orders.status, [...SHOP_STATUSES]);
    const isOwn = and(eq(orders.id, orderId), eq(orders.shopId, shopId), isShown);
    return this.findPlaced(isOwn, signal);
  }

  private async findPlaced(condition: SQL | undefined, signal: AbortSignal) {
    const found = await this.translated('find order', () =>
      this.database.transaction(signal, (tx) => read(tx, condition)),
    );
    return found && isPlaced(found.status) ? { ...found, status: found.status } : undefined;
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Orders are temporarily unavailable');
    }
  }
}

const hasKey = (buyerId: string, key: string) =>
  and(eq(orders.buyerId, buyerId), eq(orders.idempotencyKey, key));

/** Reads one order. One statement, so an order that is being deleted is whole or absent. */
async function read(tx: Transaction, condition: SQL | undefined): Promise<SavedOrder | undefined> {
  const rows = await tx
    .select({
      ...summary,
      status: orders.status,
      recipient: {
        name: orders.recipientName,
        phone: orders.recipientPhone,
        address: orders.recipientAddress,
      },
      item: {
        productId: items.productId,
        name: items.name,
        price: items.price,
        quantity: items.quantity,
      },
    })
    .from(orders)
    .innerJoin(items, eq(items.orderId, orders.id))
    .where(condition)
    .orderBy(items.position);
  const [first] = rows;
  if (!first) return undefined;
  const { item: _, ...order } = first;
  return { ...order, items: rows.map(({ item }) => item) };
}
