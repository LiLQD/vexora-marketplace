import type { OnModuleInit } from '@nestjs/common';
import { and, count, eq, ne, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import { type CartItem, type CartRepository, MAX_PRODUCTS } from '../../domain/cart.js';
import { carts, items } from './schema.js';

const now = sql`statement_timestamp()`;

export class PostgresCartRepository implements CartRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(items).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Cart schema unavailable; run make migrate', { cause });
    }
  }

  async list(userId: string, signal: AbortSignal) {
    return this.translated('list cart', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ productId: items.productId, name: items.name, quantity: items.quantity })
          .from(items)
          .where(eq(items.userId, userId))
          .orderBy(items.addedAt, items.productId),
      ),
    );
  }

  async set(userId: string, { productId, name, quantity }: CartItem, signal: AbortSignal) {
    return this.translated('set cart item', () =>
      this.database.transaction(signal, async (tx) => {
        await tx.insert(carts).values({ userId, createdAt: now }).onConflictDoNothing();
        // Simultaneous requests wait here, so none counts while another one adds.
        await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
        const [others] = await tx
          .select({ count: count() })
          .from(items)
          .where(and(eq(items.userId, userId), ne(items.productId, productId)));
        if (others!.count >= MAX_PRODUCTS) return 'cart_full';
        await tx
          .insert(items)
          .values({ userId, productId, name, quantity, addedAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: [items.userId, items.productId],
            set: { name, quantity, updatedAt: now },
          });
        return 'saved';
      }),
    );
  }

  async remove(userId: string, productId: string, signal: AbortSignal) {
    await this.translated('remove cart item', () =>
      this.database.transaction(signal, (tx) =>
        tx.delete(items).where(and(eq(items.userId, userId), eq(items.productId, productId))),
      ),
    );
  }

  async clear(userId: string, signal: AbortSignal) {
    await this.translated('clear cart', () =>
      this.database.transaction(signal, (tx) => tx.delete(items).where(eq(items.userId, userId))),
    );
  }

  async removeOrdered(
    userId: string,
    ordered: readonly Pick<CartItem, 'productId' | 'quantity'>[],
    orderedAt: Date,
    signal: AbortSignal,
  ) {
    const isOrdered = or(
      ...ordered.map(({ productId, quantity }) =>
        and(eq(items.productId, productId), eq(items.quantity, quantity)),
      ),
    );
    // A Date has milliseconds, so the column must not be compared more finely.
    const isUnchanged = sql`date_trunc('milliseconds', ${items.updatedAt}) <= ${orderedAt.toISOString()}`;
    await this.translated('remove ordered items', () =>
      this.database.transaction(signal, async (tx) => {
        await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
        await tx.delete(items).where(and(eq(items.userId, userId), isOrdered, isUnchanged));
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'The cart is temporarily unavailable');
    }
  }
}
