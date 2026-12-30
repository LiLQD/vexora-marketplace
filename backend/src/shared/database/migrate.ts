import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { driverError } from './database.errors.js';

const MODULES = ['iam', 'vendor', 'catalog', 'cart', 'orders', 'payments', 'engagement'];

/** Applies pending migrations. Each module owns its schema and history, so their order is free. */
export async function migrateUp(url: string): Promise<void> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined); // The running query also rejects.
  let step = 'connection';
  try {
    await client.connect();
    for (const module of MODULES) {
      step = `${module} migration`;
      await migrate(drizzle({ client }), {
        migrationsFolder: resolve(import.meta.dirname, '../../../migrations', module),
        migrationsSchema: module,
        migrationsTable: 'drizzle_migrations',
      });
    }
  } catch (error) {
    throw new Error(`${step} failed`, { cause: driverError(error) });
  } finally {
    await client.end().catch(() => undefined);
  }
}
