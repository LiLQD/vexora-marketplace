import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type { ProductDetails, ProductRepository, ProductStatus } from '../../domain/product.js';
import { products } from './schema.js';

const now = sql`statement_timestamp()`;
const summary = {
  id: products.id,
  name: products.name,
  price: products.price,
  status: products.status,
  createdAt: products.createdAt,
  updatedAt: products.updatedAt,
};
const product = { ...summary, description: products.description };

const isOwn = (shopId: string, productId: string) =>
  and(eq(products.id, productId), eq(products.shopId, shopId));

export class PostgresProductRepository implements ProductRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(products).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Catalog schema unavailable; run make migrate', { cause });
    }
  }

  async create(shopId: string, details: ProductDetails, signal: AbortSignal) {
    return this.translated('create product', async () => {
      const [created] = await this.database.transaction(signal, (tx) =>
        tx
          .insert(products)
          .values({ ...details, shopId, createdAt: now, updatedAt: now })
          .returning(product),
      );
      return created!;
    });
  }

  async list(shopId: string, after: Position | undefined, limit: number, signal: AbortSignal) {
    const isBehind =
      after &&
      sql`(${products.createdAt}, ${products.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list products', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select(summary)
          .from(products)
          .where(and(eq(products.shopId, shopId), isBehind))
          .orderBy(desc(products.createdAt), desc(products.id))
          .limit(limit),
      ),
    );
  }

  async find(shopId: string, productId: string, signal: AbortSignal) {
    return this.translated('find product', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select(product).from(products).where(isOwn(shopId, productId)),
      );
      return found;
    });
  }

  async update(
    shopId: string,
    productId: string,
    changes: Partial<ProductDetails & { status: ProductStatus }>,
    signal: AbortSignal,
  ) {
    return this.translated('update product', async () => {
      const [updated] = await this.database.transaction(signal, (tx) =>
        tx
          .update(products)
          .set({ ...changes, updatedAt: now })
          .where(isOwn(shopId, productId))
          .returning(product),
      );
      return updated;
    });
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Products are temporarily unavailable');
    }
  }
}
