import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { driverError } from './database.errors.js';

/** Applies pending IAM migrations. Each module owns its schema and history. */
export async function migrateUp(url: string): Promise<void> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined); // The running query also rejects.
  try {
    await client.connect();
    await migrate(drizzle({ client }), {
      migrationsFolder: resolve(import.meta.dirname, '../../../migrations/iam'),
      migrationsSchema: 'iam',
      migrationsTable: 'drizzle_migrations',
    });
  } catch (error) {
    throw new Error('IAM migration failed', { cause: driverError(error) });
  } finally {
    await client.end().catch(() => undefined);
  }
}
