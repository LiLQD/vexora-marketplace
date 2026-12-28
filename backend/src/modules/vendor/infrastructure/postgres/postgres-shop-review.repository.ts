import { and, eq, sql } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { ShopStatus } from '../../domain/shop.js';
import type { QueuePosition, ShopReview, ShopReviewRepository } from '../../domain/shop-review.js';
import type { ShopStatusChange, ShopStatusRepository } from '../../domain/shop-status.js';
import { ownShop } from './postgres-shop.repository.js';
import { shopReviews, shops, shopStatusChanges } from './schema.js';

const now = sql`statement_timestamp()`;
const reviewedShop = {
  ...ownShop,
  ownerId: shops.ownerId,
  version: shops.version,
  submittedAt: shops.submittedAt,
};

/** What admins do with shops. */
export class PostgresShopReviewRepository implements ShopReviewRepository, ShopStatusRepository {
  constructor(private readonly database: Database) {}

  async list(
    status: ShopStatus,
    after: QueuePosition | undefined,
    limit: number,
    signal: AbortSignal,
  ) {
    const isBehind =
      after &&
      sql`(${shops.submittedAt}, ${shops.id}) > (${after.submittedAt.toISOString()}, ${after.id})`;
    return this.translated('list shops', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select(reviewedShop)
          .from(shops)
          .where(and(eq(shops.status, status), isBehind))
          .orderBy(shops.submittedAt, shops.id)
          .limit(limit),
      ),
    );
  }

  async findOwner(shopId: string, signal: AbortSignal) {
    return this.translated('find shop owner', () =>
      this.database.transaction(signal, async (tx) => {
        const [shop] = await tx
          .select({ ownerId: shops.ownerId })
          .from(shops)
          .where(eq(shops.id, shopId));
        return shop?.ownerId;
      }),
    );
  }

  async review(review: ShopReview, signal: AbortSignal) {
    const { shopId, reviewerId, decision, reason, requestId } = review;
    return this.translated('review shop', () =>
      this.database.transaction(signal, async (tx) => {
        // Edits lock the same row, so the version checked here is the one that gets decided.
        const [read] = await tx
          .select(reviewedShop)
          .from(shops)
          .where(eq(shops.id, shopId))
          .for('update');
        if (!read) return 'shop_not_found';
        if (read.status !== 'pending') return 'shop_not_pending';
        if (String(read.version) !== review.version) return 'shop_changed';
        const { version, name, slug, description } = read;
        await tx.insert(shopReviews).values({
          shopId,
          version,
          reviewerId,
          decision,
          reason,
          name,
          slug,
          description,
          reviewedAt: now,
          requestId,
        });
        const [shop] = await tx
          .update(shops)
          .set({
            status: decision,
            rejectionReason: reason,
            approvedAt: decision === 'approved' ? now : null,
            updatedAt: now,
          })
          .where(eq(shops.id, shopId))
          .returning(reviewedShop);
        return shop!;
      }),
    );
  }

  async changeStatus(change: ShopStatusChange, signal: AbortSignal) {
    const { shopId, actorId, status, reason, requestId } = change;
    return this.translated('change shop status', () =>
      this.database.transaction(signal, async (tx) => {
        const [read] = await tx
          .select(reviewedShop)
          .from(shops)
          .where(eq(shops.id, shopId))
          .for('update');
        if (!read) return 'shop_not_found';
        if (status === 'suspended' && read.status !== 'approved') return 'shop_not_approved';
        if (status === 'approved' && read.status !== 'suspended') return 'shop_not_suspended';
        const { version, description } = read;
        if (change.version !== null && String(version) !== change.version) return 'shop_changed';
        await tx.insert(shopStatusChanges).values({
          shopId,
          actorId,
          status,
          reason,
          version,
          description,
          changedAt: now,
          requestId,
        });
        const suspensionReason = status === 'suspended' ? reason : null;
        const [shop] = await tx
          .update(shops)
          .set({ status, suspensionReason, updatedAt: now })
          .where(eq(shops.id, shopId))
          .returning(reviewedShop);
        return shop!;
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Shops are temporarily unavailable');
    }
  }
}
