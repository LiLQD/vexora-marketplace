import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type { ReviewContent, ReviewRepository } from '../../domain/review.js';
import { reviews } from './schema.js';

const now = sql`statement_timestamp()`;
const review = {
  id: reviews.id,
  rating: reviews.rating,
  text: reviews.text,
  createdAt: reviews.createdAt,
  updatedAt: reviews.updatedAt,
};
const isBy = (buyerId: string, productId: string) =>
  and(eq(reviews.buyerId, buyerId), eq(reviews.productId, productId));

export class PostgresReviewRepository implements ReviewRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(reviews).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Engagement schema unavailable; run make migrate', { cause });
    }
  }

  async save(
    buyerId: string,
    productId: string,
    { rating, text }: ReviewContent,
    signal: AbortSignal,
  ) {
    return this.translated('save review', async () => {
      const [saved] = await this.database.transaction(signal, (tx) =>
        tx
          .insert(reviews)
          .values({ buyerId, productId, rating, text, createdAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: [reviews.buyerId, reviews.productId],
            // A repeated request is not an edit.
            set: {
              rating,
              text,
              updatedAt: sql`CASE
                WHEN (${reviews.rating}, ${reviews.text}) = (excluded.rating, excluded.text)
                THEN ${reviews.updatedAt} ELSE excluded.updated_at END`,
            },
          })
          .returning(review),
      );
      return saved!;
    });
  }

  async find(buyerId: string, productId: string, signal: AbortSignal) {
    return this.translated('find review', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select(review).from(reviews).where(isBy(buyerId, productId)),
      );
      return found;
    });
  }

  async remove(buyerId: string, productId: string, signal: AbortSignal) {
    await this.translated('remove review', () =>
      this.database.transaction(signal, (tx) => tx.delete(reviews).where(isBy(buyerId, productId))),
    );
  }

  async summarize(productId: string, signal: AbortSignal) {
    return this.translated('summarize reviews', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx
          .select({
            count: sql<number>`count(*)::int`,
            average: sql<number | null>`round(avg(${reviews.rating}), 1)::float8`,
          })
          .from(reviews)
          .where(eq(reviews.productId, productId)),
      );
      return found!;
    });
  }

  async list(productId: string, after: Position | undefined, limit: number, signal: AbortSignal) {
    const isBehind =
      after &&
      sql`(${reviews.createdAt}, ${reviews.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list reviews', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ ...review, buyerId: reviews.buyerId })
          .from(reviews)
          .where(and(eq(reviews.productId, productId), isBehind))
          .orderBy(desc(reviews.createdAt), desc(reviews.id))
          .limit(limit),
      ),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Reviews are temporarily unavailable');
    }
  }
}
