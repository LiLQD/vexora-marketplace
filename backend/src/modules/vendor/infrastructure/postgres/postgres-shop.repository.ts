import type { OnModuleInit } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { ShopDetails, ShopRepository } from '../../domain/shop.js';
import { shops } from './schema.js';

const now = sql`statement_timestamp()`;
const ownShop = {
  id: shops.id,
  name: shops.name,
  slug: shops.slug,
  description: shops.description,
  status: shops.status,
  createdAt: shops.createdAt,
  updatedAt: shops.updatedAt,
};

// The unique constraints decide, so simultaneous requests cannot both succeed.
const violates = (error: unknown, constraint: string): boolean => {
  const cause = driverError(error);
  return cause instanceof DatabaseError && cause.constraint === constraint;
};

export class PostgresShopRepository implements ShopRepository, OnModuleInit {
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
          .values({ ...details, ownerId, createdAt: now, updatedAt: now })
          .returning(ownShop),
      );
      return shop!;
    } catch (error) {
      if (violates(error, 'vendor_shops_owner_key')) return 'shop_exists';
      if (violates(error, 'vendor_shops_slug_key')) return 'slug_taken';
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

  async update(ownerId: string, changes: Partial<ShopDetails>, signal: AbortSignal) {
    try {
      const [shop] = await this.database.transaction(signal, (tx) =>
        tx
          .update(shops)
          .set({ ...changes, updatedAt: now })
          .where(eq(shops.ownerId, ownerId))
          .returning(ownShop),
      );
      return shop ?? 'shop_not_found';
    } catch (error) {
      if (violates(error, 'vendor_shops_slug_key')) return 'slug_taken';
      throw translated(error, 'update shop');
    }
  }
}

const translated = (error: unknown, operation: string): Error =>
  translateDatabaseError(error, operation, 'Shops are temporarily unavailable');
