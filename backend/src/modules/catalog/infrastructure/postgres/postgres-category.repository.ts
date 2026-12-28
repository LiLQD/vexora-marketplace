import { eq, sql } from 'drizzle-orm';
import {
  translateDatabaseError,
  violatesConstraint,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { CategoryDetails, CategoryRepository } from '../../domain/category.js';
import { categories, PRODUCT_CATEGORY_KEY } from './schema.js';

const now = sql`statement_timestamp()`;
const category = { id: categories.id, name: categories.name, slug: categories.slug };

const translated = (error: unknown, operation: string): Error =>
  translateDatabaseError(error, operation, 'Categories are temporarily unavailable');

/** The constraints decide, so simultaneous requests cannot both succeed. */
export class PostgresCategoryRepository implements CategoryRepository {
  constructor(private readonly database: Database) {}

  async list(signal: AbortSignal) {
    try {
      return await this.database.transaction(signal, (tx) =>
        tx
          .select(category)
          .from(categories)
          .orderBy(sql`${categories.name} COLLATE "vi-x-icu"`, categories.id),
      );
    } catch (error) {
      throw translated(error, 'list categories');
    }
  }

  async create(details: CategoryDetails, signal: AbortSignal) {
    try {
      const [created] = await this.database.transaction(signal, (tx) =>
        tx
          .insert(categories)
          .values({ ...details, createdAt: now, updatedAt: now })
          .returning(category),
      );
      return created!;
    } catch (error) {
      if (violatesConstraint(error, 'catalog_categories_name_key')) return 'name_taken';
      if (violatesConstraint(error, 'catalog_categories_slug_key')) return 'slug_taken';
      throw translated(error, 'create category');
    }
  }

  async rename(categoryId: string, name: string, signal: AbortSignal) {
    try {
      const [renamed] = await this.database.transaction(signal, (tx) =>
        tx
          .update(categories)
          .set({ name, updatedAt: now })
          .where(eq(categories.id, categoryId))
          .returning(category),
      );
      return renamed;
    } catch (error) {
      if (violatesConstraint(error, 'catalog_categories_name_key')) return 'name_taken';
      throw translated(error, 'rename category');
    }
  }

  async delete(categoryId: string, signal: AbortSignal) {
    try {
      const deleted = await this.database.transaction(signal, (tx) =>
        tx.delete(categories).where(eq(categories.id, categoryId)).returning({ id: categories.id }),
      );
      return deleted.length === 1 ? 'deleted' : 'category_not_found';
    } catch (error) {
      if (violatesConstraint(error, PRODUCT_CATEGORY_KEY)) return 'category_in_use';
      throw translated(error, 'delete category');
    }
  }
}
