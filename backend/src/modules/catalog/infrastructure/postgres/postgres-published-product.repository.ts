import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type { ProductOfferRepository } from '../../domain/product-offer.js';
import type { PublishedProductRepository } from '../../domain/public-product.js';
import { categories, products, stock } from './schema.js';

// Written out rather than sent as a parameter, so that the partial indexes always match.
const isPublished = sql`${products.status} = 'published'`;
const summary = {
  id: products.id,
  shopId: products.shopId,
  name: products.name,
  price: products.price,
  category: { id: categories.id, name: categories.name, slug: categories.slug },
  inStock: sql<boolean>`${stock.quantity} > ${stock.reserved}`,
  // A constraint makes sure that published products have it.
  publishedAt: sql<Date>`${products.publishedAt}`.mapWith(products.publishedAt),
};

export class PostgresPublishedProductRepository
  implements PublishedProductRepository, ProductOfferRepository
{
  constructor(private readonly database: Database) {}

  async list(
    { shopId, categoryId }: { shopId?: string; categoryId?: string },
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ) {
    const isBehind =
      after &&
      sql`(${products.publishedAt}, ${products.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list published products', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select(summary)
          .from(products)
          .innerJoin(stock, eq(stock.productId, products.id))
          .leftJoin(categories, eq(categories.id, products.categoryId))
          .where(
            and(
              isPublished,
              shopId ? eq(products.shopId, shopId) : undefined,
              categoryId ? eq(products.categoryId, categoryId) : undefined,
              isBehind,
            ),
          )
          .orderBy(desc(products.publishedAt), desc(products.id))
          .limit(limit),
      ),
    );
  }

  async find(productId: string, signal: AbortSignal) {
    return this.translated('find published product', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx
          .select({ ...summary, description: products.description })
          .from(products)
          .innerJoin(stock, eq(stock.productId, products.id))
          .leftJoin(categories, eq(categories.id, products.categoryId))
          .where(and(isPublished, eq(products.id, productId))),
      );
      return found;
    });
  }

  async findMany(productIds: readonly string[], signal: AbortSignal) {
    return this.translated('find product offers', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({
            id: products.id,
            shopId: products.shopId,
            name: products.name,
            price: products.price,
            available: sql<number>`${stock.quantity} - ${stock.reserved}`,
          })
          .from(products)
          .innerJoin(stock, eq(stock.productId, products.id))
          .where(and(isPublished, inArray(products.id, [...productIds]))),
      ),
    );
  }

  async findCategoryId(slug: string, signal: AbortSignal) {
    return this.translated('find category', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug)),
      );
      return found?.id;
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
