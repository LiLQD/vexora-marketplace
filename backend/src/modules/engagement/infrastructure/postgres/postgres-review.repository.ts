import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type { ReplyRepository } from '../../domain/reply.js';
import type { ReviewContent, ReviewRepository } from '../../domain/review.js';
import { reviews } from './schema.js';

const now = sql`statement_timestamp()`;
export const reviewColumns = {
  id: reviews.id,
  rating: reviews.rating,
  text: reviews.text,
  createdAt: reviews.createdAt,
  updatedAt: reviews.updatedAt,
  reply: reviews.reply,
  repliedAt: reviews.repliedAt,
  replyUpdatedAt: reviews.replyUpdatedAt,
};
const ownColumns = { ...reviewColumns, hiddenReason: reviews.hiddenReason };

type ReplyColumns = Pick<typeof reviews.$inferSelect, 'reply' | 'repliedAt' | 'replyUpdatedAt'>;

/** Turns the three columns into one reply. A constraint makes sure that all are set, or none. */
export function withReply<Row extends ReplyColumns>(row: Row) {
  const { reply: text, repliedAt: createdAt, replyUpdatedAt: updatedAt, ...review } = row;
  const reply = text !== null && createdAt && updatedAt ? { text, createdAt, updatedAt } : null;
  return { ...review, reply };
}

const isVisible = isNull(reviews.hiddenAt);
const isBy = (buyerId: string, productId: string) =>
  and(eq(reviews.buyerId, buyerId), eq(reviews.productId, productId));

export class PostgresReviewRepository implements ReviewRepository, ReplyRepository, OnModuleInit {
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
            setWhere: isVisible,
            // A repeated request is not an edit.
            set: {
              rating,
              text,
              updatedAt: sql`CASE
                WHEN (${reviews.rating}, ${reviews.text}) = (excluded.rating, excluded.text)
                THEN ${reviews.updatedAt} ELSE excluded.updated_at END`,
            },
          })
          .returning(ownColumns),
      );
      return saved ? withReply(saved) : 'review_hidden';
    });
  }

  async find(buyerId: string, productId: string, signal: AbortSignal) {
    return this.translated('find review', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select(ownColumns).from(reviews).where(isBy(buyerId, productId)),
      );
      return found && withReply(found);
    });
  }

  async remove(buyerId: string, productId: string, signal: AbortSignal) {
    return this.translated('remove review', () =>
      this.database.transaction(signal, async (tx) => {
        // Waits for an admin who is hiding the review right now.
        const [found] = await tx
          .select({ hiddenAt: reviews.hiddenAt })
          .from(reviews)
          .where(isBy(buyerId, productId))
          .for('update');
        if (found?.hiddenAt) return 'review_hidden';
        await tx.delete(reviews).where(isBy(buyerId, productId));
        return 'removed';
      }),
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
          .where(and(eq(reviews.productId, productId), isVisible)),
      );
      return found!;
    });
  }

  async list(productId: string, after: Position | undefined, limit: number, signal: AbortSignal) {
    const isBehind =
      after &&
      sql`(${reviews.createdAt}, ${reviews.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list reviews', async () => {
      const found = await this.database.transaction(signal, (tx) =>
        tx
          .select({ ...reviewColumns, buyerId: reviews.buyerId })
          .from(reviews)
          .where(and(eq(reviews.productId, productId), isVisible, isBehind))
          .orderBy(desc(reviews.createdAt), desc(reviews.id))
          .limit(limit),
      );
      return found.map(withReply);
    });
  }

  async findProductId(reviewId: string, signal: AbortSignal) {
    return this.translated('find reviewed product', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx
          .select({ productId: reviews.productId })
          .from(reviews)
          .where(and(eq(reviews.id, reviewId), isVisible)),
      );
      return found?.productId;
    });
  }

  async saveReply(reviewId: string, text: string, signal: AbortSignal) {
    return this.translated('save reply', async () => {
      const [saved] = await this.database.transaction(signal, (tx) =>
        tx
          .update(reviews)
          .set({
            reply: text,
            repliedAt: sql`coalesce(${reviews.repliedAt}, ${now})`,
            // A repeated request is not an edit.
            replyUpdatedAt: sql`CASE WHEN ${reviews.reply} = ${text}
              THEN ${reviews.replyUpdatedAt} ELSE ${now} END`,
          })
          .where(and(eq(reviews.id, reviewId), isVisible))
          .returning(reviewColumns),
      );
      return (saved && withReply(saved).reply) ?? undefined;
    });
  }

  async removeReply(reviewId: string, signal: AbortSignal) {
    await this.translated('remove reply', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .update(reviews)
          .set({ reply: null, repliedAt: null, replyUpdatedAt: null })
          .where(and(eq(reviews.id, reviewId), isVisible)),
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
