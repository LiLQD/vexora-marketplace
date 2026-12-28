import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Describes migrations/vendor for typed queries; the SQL files define the schema.
const vendor = pgSchema('vendor');
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const shops = vendor.table('shops', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A user in the iam module, without a foreign key. */
  ownerId: uuid('owner_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  description: text('description').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: instant('created_at').notNull(),
  updatedAt: instant('updated_at').notNull(),
});
