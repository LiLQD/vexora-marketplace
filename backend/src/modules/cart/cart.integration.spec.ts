import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { PostgresCartRepository } from './infrastructure/postgres/postgres-cart.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let carts: PostgresCartRepository;

const newApp = (url: string) => {
  const logger = createLogger('info', { write: () => undefined });
  return createApp(AppModule.forRoot(loadConfig({ DATABASE_URL: url }), logger), logger);
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(url);
  app = await newApp(url);
  await app.init();
  carts = app.get(PostgresCartRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const set = (userId: string, productId: string, quantity = 1, name = 'Túi vải') =>
  carts.set(userId, { productId, name, quantity }, soon());
const list = (userId: string) => carts.list(userId, soon());
const many = <T>(times: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => work(i)));

describe('the cart schema', () => {
  it('has its own history and no foreign keys to other modules, and is required at startup', async () => {
    await migrateUp(container.getConnectionUri());
    const history = await admin.query('SELECT 1 FROM cart.drizzle_migrations');
    expect(history.rowCount).toBe(1);
    const keys = await admin.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'cart'::regnamespace
       AND (SELECT relnamespace FROM pg_class WHERE oid = confrelid) <> connamespace`,
    );
    expect(keys.rowCount).toBe(0);

    await admin.query('CREATE DATABASE without_cart');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/without_cart';
    await migrateUp(url.href);
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.query('DROP SCHEMA cart CASCADE');
    await client.end();
    const incomplete = await newApp(url.href);
    await expect(incomplete.init()).rejects.toThrow('Cart schema unavailable; run make migrate');
    await incomplete.close();
  });

  it('refuses quantities out of range', async () => {
    for (const quantity of [0, 100]) {
      const insert = admin.query(
        `WITH owner AS (
           INSERT INTO cart.carts VALUES (gen_random_uuid(), now()) RETURNING user_id
         )
         INSERT INTO cart.items SELECT user_id, gen_random_uuid(), 'x', $1, now(), now() FROM owner`,
        [quantity],
      );
      // The foreign key is checked at the end, so the range is what fails.
      await expect(insert).rejects.toThrow('cart_items_quantity_range');
    }
  });
});

describe('carts with PostgreSQL', () => {
  it('keep the order of adding, and the last quantity and name', async () => {
    const user = randomUUID();
    const products = Array.from({ length: 5 }, () => randomUUID());
    for (const product of products) expect(await set(user, product)).toBe('saved');
    expect(await set(user, products[1]!, 99, 'New name')).toBe('saved');
    const found = await list(user);
    expect(found.map(({ productId }) => productId)).toEqual(products);
    expect(found[1]).toEqual({ productId: products[1], name: 'New name', quantity: 99 });
    // Rows are often stored in the order of adding, which would hide a missing sort.
    await admin.query(
      `UPDATE cart.items SET added_at = added_at - interval '1 day' WHERE product_id = $1`,
      [products[4]],
    );
    const [last, ...rest] = products.toReversed();
    const moved = (await list(user)).map(({ productId }) => productId);
    expect(moved).toEqual([last, ...rest.toReversed()]);
  });

  it('belong to one user', async () => {
    const [user, other, product] = [randomUUID(), randomUUID(), randomUUID()];
    await set(user, product, 2);
    expect(await list(other)).toEqual([]);
    await set(other, product, 3);
    await carts.remove(other, product, soon());
    await carts.remove(other, product, soon());
    expect(await list(other)).toEqual([]);
    await set(other, product, 4);
    await carts.clear(other, soon());
    expect(await list(user)).toEqual([{ productId: product, name: 'Túi vải', quantity: 2 }]);
    await carts.remove(user, product, soon());
    await carts.clear(user, soon());
    expect(await list(user)).toEqual([]);
  });

  it('hold a product once when it is set many times at once', async () => {
    const [user, product] = [randomUUID(), randomUUID()];
    expect(await many(20, (i) => set(user, product, i + 1))).toEqual(Array(20).fill('saved'));
    expect(await list(user)).toHaveLength(1);
  });

  it('never hold more than 100 products', async () => {
    const user = randomUUID();
    await many(90, () => set(user, randomUUID()));
    const outcomes = await many(40, () => set(user, randomUUID()));
    expect(outcomes.filter((outcome) => outcome === 'saved')).toHaveLength(10);
    const found = await list(user);
    expect(found).toHaveLength(100);
    // Products that are already there can still change, and removing one makes room.
    expect(await set(user, found[0]!.productId, 7)).toBe('saved');
    expect(await set(user, randomUUID())).toBe('cart_full');
    await carts.remove(user, found[0]!.productId, soon());
    expect(await set(user, randomUUID())).toBe('saved');
  });

  it('give up what was ordered, unless it changed since then', async () => {
    const [user, other] = [randomUUID(), randomUUID()];
    const [ordered, quantity, later, kept] = Array.from({ length: 4 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
    ];
    for (const product of [ordered, quantity, later, kept]) await set(user, product, 2);
    await set(other, ordered, 2);
    // Within the same millisecond as the order, and one millisecond after it.
    const change = `UPDATE cart.items SET updated_at = $2 WHERE product_id = $1`;
    await admin.query(change, [ordered, '2026-01-01T00:00:00.123900Z']);
    await admin.query(change, [quantity, '2026-01-01T00:00:00Z']);
    await admin.query(change, [later, '2026-01-01T00:00:00.124000Z']);
    const items = [
      { productId: ordered, quantity: 2 },
      { productId: quantity, quantity: 1 },
      { productId: later, quantity: 2 },
    ];
    const orderedAt = new Date('2026-01-01T00:00:00.123Z');
    for (let attempt = 0; attempt < 2; attempt++) {
      await carts.removeOrdered(user, items, orderedAt, soon());
      const left = (await list(user)).map(({ productId }) => productId);
      expect(left).toEqual([quantity, later, kept]);
    }
    expect(await list(other)).toHaveLength(1);
  });
});
