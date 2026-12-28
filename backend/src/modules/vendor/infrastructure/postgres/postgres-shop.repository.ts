import type { OnModuleInit } from '@nestjs/common';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
  violatesConstraint,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { ApprovedShop, PublicShopRepository } from '../../domain/public-shop.js';
import { changesFixedIdentity, type ShopDetails, type ShopRepository } from '../../domain/shop.js';
import { shops } from './schema.js';

const now = sql`statement_timestamp()`;
/** Every column of a Shop. */
export const ownShop = {
  id: shops.id,
  name: shops.name,
  slug: shops.slug,
  description: shops.description,
  status: shops.status,
  rejectionReason: shops.rejectionReason,
  suspensionReason: shops.suspensionReason,
  approvedAt: shops.approvedAt,
  createdAt: shops.createdAt,
  updatedAt: shops.updatedAt,
};

/** The unique constraints decide, so simultaneous requests cannot both succeed. */
export class PostgresShopRepository implements ShopRepository, PublicShopRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(shops).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Vendor schema unavailable; run make migrate', { cause });
    }
  }

  async create(ownerId: string, details: ShopDetails, signal: AbortSignal) {
    try {
      const [shop] = await this.database.transaction(signal, (tx) =>
        tx
          .insert(shops)
          .values({ ...details, ownerId, submittedAt: now, createdAt: now, updatedAt: now })
          .returning(ownShop),
      );
      return shop!;
    } catch (error) {
      if (violatesConstraint(error, 'vendor_shops_owner_key')) return 'shop_exists';
      if (violatesConstraint(error, 'vendor_shops_slug_key')) return 'slug_taken';
      throw translated(error, 'create shop');
    }
  }

  async findByOwner(ownerId: string, signal: AbortSignal) {
    try {
      const [shop] = await this.database.transaction(signal, (tx) =>
        tx.select(ownShop).from(shops).where(eq(shops.ownerId, ownerId)),
      );
      return shop;
    } catch (error) {
      throw translated(error, 'find shop');
    }
  }

  async findApproved(slug: string, signal: AbortSignal) {
    const [found] = await this.approved(eq(shops.slug, slug), signal);
    return found;
  }

  async findManyApproved(shopIds: readonly string[], signal: AbortSignal) {
    return this.approved(inArray(shops.id, [...shopIds]), signal);
  }

  async update(ownerId: string, changes: Partial<ShopDetails>, signal: AbortSignal) {
    try {
      return await this.database.transaction(signal, async (tx) => {
        // Reviews lock the same row, so nobody approves a text that changes meanwhile.
        const [current] = await tx
          .select({ status: shops.status, name: shops.name, slug: shops.slug })
          .from(shops)
          .where(eq(shops.ownerId, ownerId))
          .for('update');
        if (!current) return 'shop_not_found';
        if (changesFixedIdentity(current, changes)) return 'shop_identity_fixed';
        const [shop] = await tx
          .update(shops)
          .set({
            ...changes,
            version: sql`${shops.version} + 1`,
            updatedAt: now,
            // A shop that is already waiting keeps its place in the queue.
            ...(current.status === 'rejected' && {
              status: 'pending' as const,
              rejectionReason: null,
              submittedAt: now,
            }),
          })
          .where(eq(shops.ownerId, ownerId))
          .returning(ownShop);
        return shop!;
      });
    } catch (error) {
      if (violatesConstraint(error, 'vendor_shops_slug_key')) return 'slug_taken';
      throw translated(error, 'update shop');
    }
  }

  private async approved(condition: SQL, signal: AbortSignal): Promise<ApprovedShop[]> {
    try {
      const found = await this.database.transaction(signal, (tx) =>
        tx
          .select({ ...ownShop, ownerId: shops.ownerId })
          .from(shops)
          .where(and(condition, eq(shops.status, 'approved'))),
      );
      return found.map(({ ownerId, id, name, slug, description, approvedAt }) => ({
        ownerId,
        shop: { id, name, slug, description, approvedAt: approvedAt! },
      }));
    } catch (error) {
      throw translated(error, 'find public shops');
    }
  }
}

const translated = (error: unknown, operation: string): Error =>
  translateDatabaseError(error, operation, 'Shops are temporarily unavailable');
