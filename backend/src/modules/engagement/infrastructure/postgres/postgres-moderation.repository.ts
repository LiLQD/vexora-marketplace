import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { Position } from '../../../../shared/paging/page.js';
import type { ModerationRepository, NewStatus } from '../../domain/moderation.js';
import { reviewColumns, withReply } from './postgres-review.repository.js';
import { reviews, reviewStatusChanges } from './schema.js';

const now = sql`statement_timestamp()`;
const moderated = {
  ...reviewColumns,
  buyerId: reviews.buyerId,
  productId: reviews.productId,
  hiddenAt: reviews.hiddenAt,
  hiddenReason: reviews.hiddenReason,
};

/** What admins do with reviews. */
export class PostgresModerationRepository implements ModerationRepository {
  constructor(private readonly database: Database) {}

  async find(reviewId: string, signal: AbortSignal) {
    return this.translated('find moderated review', async () => {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx.select(moderated).from(reviews).where(eq(reviews.id, reviewId)),
      );
      return found && withReply(found);
    });
  }

  async history(reviewId: string, limit: number, signal: AbortSignal) {
    const { status, reason, actorId, rating, text, reply, changedAt } = reviewStatusChanges;
    return this.translated('read review history', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ status, reason, actorId, rating, text, reply, changedAt })
          .from(reviewStatusChanges)
          .where(eq(reviewStatusChanges.reviewId, reviewId))
          .orderBy(desc(changedAt), desc(reviewStatusChanges.id))
          .limit(limit),
      ),
    );
  }

  async listHidden(after: Position | undefined, limit: number, signal: AbortSignal) {
    const isBehind =
      after && sql`(${reviews.hiddenAt}, ${reviews.id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list hidden reviews', async () => {
      const found = await this.database.transaction(signal, (tx) =>
        tx
          .select({
            ...moderated,
            hiddenAt: sql<Date>`${reviews.hiddenAt}`.mapWith(reviews.hiddenAt),
          })
          .from(reviews)
          .where(and(isNotNull(reviews.hiddenAt), isBehind))
          .orderBy(desc(reviews.hiddenAt), desc(reviews.id))
          .limit(limit),
      );
      return found.map(withReply);
    });
  }

  async changeStatus(change: NewStatus, signal: AbortSignal) {
    const { reviewId, actorId, status, reason, requestId } = change;
    return this.translated('change review status', () =>
      this.database.transaction(signal, async (tx) => {
        // Edits, removals, and replies lock the same row, so the history keeps what was judged.
        const [read] = await tx
          .select(moderated)
          .from(reviews)
          .where(eq(reviews.id, reviewId))
          .for('update');
        if (!read) return 'review_not_found';
        if (status === 'hidden' && read.hiddenAt) return 'review_already_hidden';
        if (status === 'visible' && !read.hiddenAt) return 'review_not_hidden';
        const { buyerId, productId, rating, text, reply } = read;
        await tx.insert(reviewStatusChanges).values({
          reviewId,
          buyerId,
          productId,
          actorId,
          status,
          reason,
          rating,
          text,
          reply,
          changedAt: now,
          requestId,
        });
        const [saved] = await tx
          .update(reviews)
          .set(
            status === 'hidden'
              ? { hiddenAt: now, hiddenReason: reason }
              : { hiddenAt: null, hiddenReason: null },
          )
          .where(eq(reviews.id, reviewId))
          .returning(moderated);
        return withReply(saved!);
      }),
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
