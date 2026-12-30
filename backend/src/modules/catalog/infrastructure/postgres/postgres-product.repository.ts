import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
  violatesConstraint,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type {
  ProductChanges,
  ProductDetails,
  ProductRepository,
  ProductShopRepository,
  ProductStatus,
} from '../../domain/product.js';
import { categories, lockedStock, PRODUCT_CATEGORY_KEY, products, stock } from './schema.js';

const now = sql`statement_timestamp()`;
const summary = {
  id: products.id,
  name: products.name,
  price: products.price,
  status: products.status,
  createdAt: products.createdAt,
  updatedAt: products.updatedAt,
  category: { id: categories.id, name: categories.name, slug: categories.slug },
  stock: { quantity: stock.quantity, reserved: stock.reserved },
};
const product = { ...summary, description: products.description };

const isOwn = (shopId: string, productId: string) =>
  and(eq(products.id, productId), eq(products.shopId, shopId));

const findOwn = async (tx: Transaction, shopId: string, productId: string) => {
  const [found] = await tx
    .select(product)
    .from(products)
    .innerJoin(stock, eq(stock.productId, products.id))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .where(isOwn(shopId, productId));
  return found;
};

/** The foreign key decides, so a category that is being deleted cannot be chosen. */
const refuseCategory = (error: unknown): 'category_not_found' => {
  if (violatesConstraint(error, PRODUCT_CATEGORY_KEY)) return 'category_not_found';
  throw error;
};

export class PostgresProductRepository
  implements ProductRepository, ProductShopRepository, OnModuleInit
{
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

  async create(
    shopId: string,
    details: ProductDetails & { categoryId?: string },
    signal: AbortSignal,
  ) {
    return this.translated('create product', () =>
      this.database
        .transaction(signal, async (tx) => {
          const [created] = await tx
            .insert(products)
            .values({ ...details, shopId, createdAt: now, updatedAt: now })
            .returning({ id: products.id });
          await tx.insert(stock).values({ productId: created!.id });
          return (await findOwn(tx, shopId, created!.id))!;
        })
        .catch(refuseCategory),
    );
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
          .innerJoin(stock, eq(stock.productId, products.id))
          .leftJoin(categories, eq(categories.id, products.categoryId))
          .where(and(eq(products.shopId, shopId), isBehind))
          .orderBy(desc(products.createdAt), desc(products.id))
          .limit(limit),
      ),
    );
  }

  async find(shopId: string, productId: string, signal: AbortSignal) {
    return this.translated('find product', () =>
      this.database.transaction(signal, (tx) => findOwn(tx, shopId, productId)),
    );
  }

  async update(
    shopId: string,
    productId: string,
    changes: ProductChanges & { status?: ProductStatus },
    signal: AbortSignal,
  ) {
    return this.translated('update product', () =>
      this.database
        .transaction(signal, async (tx) => {
          const needsCategory = changes.status === 'published' && !changes.categoryId;
          const isReady = needsCategory ? isNotNull(products.categoryId) : undefined;
          const updated = await tx
            .update(products)
            .set({
              ...changes,
              ...(changes.status === 'published' && {
                publishedAt: sql`coalesce(${products.publishedAt}, ${now})`,
              }),
              updatedAt: now,
            })
            .where(and(isOwn(shopId, productId), isReady))
            .returning({ id: products.id });
          const found = await findOwn(tx, shopId, productId);
          return found && updated.length === 0 ? 'category_required' : found;
        })
        .catch(refuseCategory),
    );
  }

  async setQuantity(
    shopId: string,
    productId: string,
    { quantity, expected }: { quantity: number; expected: number },
    signal: AbortSignal,
  ) {
    return this.translated('set stock', () =>
      this.database.transaction(signal, async (tx) => {
        // Orders lock the same row, so none can reserve what is being taken away.
        const [current] = await tx
          .select({ quantity: lockedStock.quantity, reserved: lockedStock.reserved })
          .from(lockedStock)
          .innerJoin(products, eq(products.id, lockedStock.productId))
          .where(isOwn(shopId, productId))
          .for('update', { of: lockedStock });
        if (!current) return undefined;
        if (current.quantity !== quantity) {
          if (current.quantity !== expected) return 'stock_changed';
          if (quantity < current.reserved) return 'stock_reserved';
          await tx.update(stock).set({ quantity }).where(eq(stock.productId, productId));
        }
        return findOwn(tx, shopId, productId);
      }),
    );
  }

  async findShopId(productId: string, signal: AbortSignal) {
    return this.translated('find product shop', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select({ shopId: products.shopId }).from(products).where(eq(products.id, productId)),
      );
      return found?.shopId;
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
