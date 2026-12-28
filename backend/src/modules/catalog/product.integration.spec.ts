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
import { vnd } from '../../shared/money/vnd.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let products: PostgresProductRepository;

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
  await admin.query(
    `INSERT INTO catalog.categories (id, name, slug, created_at, updated_at)
     VALUES ($1, 'Bags', 'bags', now(), now())`,
    [CATEGORY],
  );
  products = app.get(PostgresProductRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const DETAILS = { name: 'Túi vải', description: 'Handmade.\nCotton.', price: vnd(150_000) };
const CATEGORY = 'cccccccc-0000-4000-8000-000000000000';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
async function create(shopId: string, name = DETAILS.name) {
  const created = await products.create(shopId, { ...DETAILS, name, categoryId: CATEGORY }, soon());
  if (typeof created === 'string') throw new Error(created);
  return created;
}
const names = (found: { name: string }[]) => found.map(({ name }) => name);

describe('the catalog schema', () => {
  it('has its own history and no foreign keys to other modules, and is required at startup', async () => {
    await migrateUp(container.getConnectionUri());
    const history = await admin.query('SELECT 1 FROM catalog.drizzle_migrations');
    expect(history.rowCount).toBe(3);
    const keys = await admin.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'catalog'::regnamespace
       AND (SELECT relnamespace FROM pg_class WHERE oid = confrelid) <> connamespace`,
    );
    expect(keys.rowCount).toBe(0);

    await admin.query('CREATE DATABASE without_catalog');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/without_catalog';
    await migrateUp(url.href);
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.query('DROP SCHEMA catalog CASCADE');
    await client.end();
    const incomplete = await newApp(url.href);
    await expect(incomplete.init()).rejects.toThrow('Catalog schema unavailable; run make migrate');
    await incomplete.close();
  });

  it.each([
    ['name_length', { name: '' }],
    ['name_length', { name: 'x'.repeat(121) }],
    ['description_length', { description: 'x'.repeat(5_001) }],
    ['price_range', { price: 999 }],
    ['price_range', { price: 1_000_000_001 }],
    ['status_known', { status: 'sold' }],
  ])('enforces %s', async (constraint, change) => {
    const row = { ...DETAILS, status: 'draft', ...change };
    const insert = admin.query(
      `INSERT INTO catalog.products (shop_id, name, description, price, status, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, now(), now())`,
      [row.name, row.description, row.price, row.status],
    );
    await expect(insert).rejects.toThrow(`catalog_products_${constraint}`);
  });
});

describe('products with PostgreSQL', () => {
  it('creates a draft and changes only what is given', async () => {
    const shop = randomUUID();
    const created = await create(shop);
    expect(created).toMatchObject({
      ...DETAILS,
      status: 'draft',
      stock: { quantity: 0, reserved: 0 },
    });
    expect(await products.find(shop, created.id, soon())).toEqual(created);
    const price = vnd(1_000_000_000);
    expect(await products.update(shop, created.id, { price }, soon())).toMatchObject({ price });
    const updated = (await products.find(shop, created.id, soon()))!;
    expect(updated).toEqual({ ...created, price, updatedAt: updated.updatedAt });
    expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    const published = await products.update(shop, created.id, { status: 'published' }, soon());
    expect(published).toMatchObject({ price, status: 'published' });
  });

  it('keeps shops apart', async () => {
    const [shop, other] = [randomUUID(), randomUUID()];
    const created = await create(shop);
    expect(await products.find(other, created.id, soon())).toBeUndefined();
    expect(await products.update(other, created.id, { name: 'Taken' }, soon())).toBeUndefined();
    expect(await products.list(other, undefined, 10, soon())).toEqual([]);
    expect(await products.find(shop, UNKNOWN, soon())).toBeUndefined();
    expect(await products.find(shop, created.id, soon())).toEqual(created);
  });

  it('keeps simultaneous edits of different fields and a publication', async () => {
    const shop = randomUUID();
    for (let round = 0; round < 10; round++) {
      const { id } = await create(shop);
      const changes = [
        { name: 'New name' },
        { description: 'New text' },
        { price: vnd(2_000) },
        { status: 'published' as const },
      ];
      await Promise.all(changes.map((change) => products.update(shop, id, change, soon())));
      const expected = Object.assign({}, ...changes) as object;
      expect(await products.find(shop, id, soon())).toMatchObject(expected);
    }
  });

  it('lists the newest first, also in pages with equal times', async () => {
    const shop = randomUUID();
    await create(shop, 'first');
    await create(shop, 'second');
    await admin.query(
      `INSERT INTO catalog.products (shop_id, name, description, price, created_at, updated_at)
       SELECT $1, 'same-' || n, 'x', 1000, '2026-01-01 00:00:00.1236Z', now()
       FROM generate_series(1, 6) AS n`,
      [shop],
    );
    await admin.query(
      'INSERT INTO catalog.stock (product_id) SELECT id FROM catalog.products WHERE shop_id = $1 ON CONFLICT DO NOTHING',
      [shop],
    );
    const all = await products.list(shop, undefined, 100, soon());
    expect(names(all).slice(0, 2)).toEqual(['second', 'first']);
    expect(all[0]).not.toHaveProperty('description');
    const paged: typeof all = [];
    let page = await products.list(shop, undefined, 3, soon());
    while (page.length > 0) {
      paged.push(...page);
      const { createdAt: at, id } = page.at(-1)!;
      page = await products.list(shop, { at, id }, 3, soon());
    }
    expect(paged).toEqual(all);
    expect(paged).toHaveLength(8);
  });

  it('refuses to read an amount that a number cannot hold', async () => {
    const shop = randomUUID();
    const { id } = await create(shop);
    await admin.query('ALTER TABLE catalog.products DROP CONSTRAINT catalog_products_price_range');
    await admin.query('UPDATE catalog.products SET price = 9007199254740993 WHERE id = $1', [id]);
    await expect(products.find(shop, id, soon())).rejects.toThrow('find product failed');
  });
});
