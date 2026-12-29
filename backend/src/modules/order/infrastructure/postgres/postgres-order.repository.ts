import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type {
  Order,
  OrderDraft,
  OrderRepository,
  OrderSummary,
  SavedOrder,
} from '../../domain/order.js';
import { canMove, isPlaced, type OrderState, type OrderStatus } from '../../domain/order-status.js';
import { items, orders } from './schema.js';

const now = sql`statement_timestamp()`;
// Written out rather than sent as parameters, so that the partial index always matches.
const isVisible = sql`${orders.status} NOT IN ('placing', 'abandoned')`;
const summary = {
  id: orders.id,
  shop: { id: orders.shopId, name: orders.shopName, slug: orders.shopSlug },
  total: orders.total,
  createdAt: orders.createdAt,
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

  async moveTo(orderId: string, to: OrderState, signal: AbortSignal) {
    return this.translated('change order state', () =>
      this.database.transaction(signal, async (tx) => {
        const [found] = await tx
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update');
        if (!found || !canMove(found.status, to)) return found?.status;
        await tx.update(orders).set({ status: to, updatedAt: now }).where(eq(orders.id, orderId));
        return to;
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
    const isBehind =
      after && sql`(${orders.createdAt}, ${orders.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list orders', () =>
      this.database.transaction(signal, (tx): Promise<OrderSummary[]> =>
        tx
          // isVisible leaves only these states.
          .select({ ...summary, status: sql<OrderStatus>`${orders.status}` })
          .from(orders)
          .where(and(isVisible, eq(orders.buyerId, buyerId), isBehind))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(limit),
      ),
    );
  }

  async find(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order | undefined> {
    const isOwn = and(eq(orders.id, orderId), eq(orders.buyerId, buyerId));
    const found = await this.translated('find order', () =>
      this.database.transaction(signal, (tx) => read(tx, isOwn)),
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
