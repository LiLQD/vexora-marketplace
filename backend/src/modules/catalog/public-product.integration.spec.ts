import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { Database } from '../../shared/database/database.js';
import { vnd } from '../../shared/money/vnd.js';
import { PostgresCategoryRepository } from './infrastructure/postgres/postgres-category.repository.js';
import { PostgresPublishedProductRepository } from './infrastructure/postgres/postgres-published-product.repository.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let categories: PostgresCategoryRepository;
let published: PostgresPublishedProductRepository;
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
  categories = app.get(PostgresCategoryRepository, { strict: false });
  published = app.get(PostgresPublishedProductRepository, { strict: false });
  products = app.get(PostgresProductRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const DETAILS = { name: 'Túi vải', description: 'Handmade', price: vnd(150_000) };

async function newCategory(slug = `slug-${randomUUID()}`) {
  const created = await categories.create({ name: slug, slug }, soon());
  if (typeof created === 'string') throw new Error(created);
  return created;
}
async function newProduct(shopId: string, categoryId: string, status: 'draft' | 'published') {
  const created = await products.create(shopId, { ...DETAILS, categoryId }, soon());
  if (typeof created === 'string') throw new Error(created);
  await products.update(shopId, created.id, { status }, soon());
  return created.id;
}
type Filter = Parameters<typeof published.list>[0];
async function listAll(filter: Filter, size: number) {
  const all: Awaited<ReturnType<typeof published.list>> = [];
  let page = await published.list(filter, undefined, size, soon());
  while (page.length > 0) {
    all.push(...page);
    const { publishedAt: at, id } = page.at(-1)!;
    page = await published.list(filter, { at, id }, size, soon());
  }
  return all;
}

describe('published products', () => {
  it('are found without private details, and drafts are not', async () => {
    const [shop, category] = [randomUUID(), await newCategory()];
    const id = await newProduct(shop, category.id, 'published');
    const draft = await newProduct(shop, category.id, 'draft');
    const found = (await published.find(id, soon()))!;
    expect(found).toEqual({
      ...DETAILS,
      id,
      shopId: shop,
      category,
      inStock: false,
      publishedAt: expect.any(Date) as Date,
    });
    const { description: _, ...summary } = found;
    expect(await published.list({ shopId: shop }, undefined, 10, soon())).toEqual([summary]);
    expect(await published.find(draft, soon())).toBeUndefined();
    await products.update(shop, id, { status: 'draft' }, soon());
    expect(await published.find(id, soon())).toBeUndefined();
    expect(await published.list({ shopId: shop }, undefined, 10, soon())).toEqual([]);
  });

  it('are in stock while something is not reserved', async () => {
    const shop = randomUUID();
    const id = await newProduct(shop, (await newCategory()).id, 'published');
    const set = (quantity: number, reserved: number) =>
      admin.query('UPDATE catalog.stock SET quantity = $2, reserved = $3 WHERE product_id = $1', [
        id,
        quantity,
        reserved,
      ]);
    const offers = () => published.findMany([id, randomUUID()], soon());
    await set(3, 2);
    const { name, price } = DETAILS;
    expect(await offers()).toEqual([{ id, shopId: shop, name, price, available: 1 }]);
    expect(await published.find(id, soon())).toMatchObject({ inStock: true });
    await set(3, 3);
    expect(await published.find(id, soon())).toMatchObject({ inStock: false });
    expect(await offers()).toMatchObject([{ available: 0 }]);
    await products.update(shop, id, { status: 'draft' }, soon());
    expect(await offers()).toEqual([]);
  });

  it('keep the time of the first publication', async () => {
    const [shop, category] = [randomUUID(), await newCategory()];
    const first = await newProduct(shop, category.id, 'published');
    const second = await newProduct(shop, category.id, 'published');
    const { publishedAt } = (await published.find(first, soon()))!;
    for (const status of ['draft', 'published', 'published'] as const) {
      await products.update(shop, first, { status }, soon());
    }
    expect(await published.find(first, soon())).toMatchObject({ publishedAt });
    const listed = await published.list({ shopId: shop }, undefined, 10, soon());
    expect(listed.map(({ id }) => id)).toEqual([second, first]);
    const erase = admin.query('UPDATE catalog.products SET published_at = NULL WHERE id = $1', [
      first,
    ]);
    await expect(erase).rejects.toThrow('catalog_products_published_at');
  });

  it('published at the same moment have a fixed order', async () => {
    const [shop, category] = [randomUUID(), await newCategory()];
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await newProduct(shop, category.id, 'published'));
    await admin.query('UPDATE catalog.products SET published_at = now() WHERE shop_id = $1', [
      shop,
    ]);
    // Without the index PostgreSQL has to sort, and shows whether the query names the ID.
    await admin.query('ALTER DATABASE test SET enable_indexscan = off');
    const other = await newApp(container.getConnectionUri());
    await other.init();
    const sorting = other.get(PostgresPublishedProductRepository, { strict: false });
    const listed = await sorting.list({ shopId: shop }, undefined, 10, soon());
    await other.close();
    await admin.query('ALTER DATABASE test RESET enable_indexscan');
    expect(listed.map(({ id }) => id)).toEqual(ids.toSorted().toReversed());
  });

  it('finds categories by slug', async () => {
    const { id } = await newCategory('known-slug');
    expect(await published.findCategoryId('known-slug', soon())).toBe(id);
    expect(await published.findCategoryId('other-slug', soon())).toBeUndefined();
  });
});

describe('many published products', () => {
  const shops = Array.from({ length: 100 }, () => randomUUID());
  const categoryIds: string[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 50; i++) categoryIds.push((await newCategory()).id);
    // Ten products share each time. Every fifth is a draft.
    await admin.query(
      `INSERT INTO catalog.products
         (shop_id, category_id, name, description, price, status, published_at, created_at, updated_at)
       SELECT ($1::uuid[])[1 + n % 100], ($2::uuid[])[1 + n % 49], 'p' || n, 'x', 1000,
         CASE WHEN n % 5 = 0 THEN 'draft' ELSE 'published' END,
         '2026-01-01T00:00:00Z'::timestamptz + (n / 10) * interval '1 second', now(), now()
       FROM generate_series(1, 20000) AS n`,
      [shops, categoryIds],
    );
    await admin.query(
      'INSERT INTO catalog.stock (product_id) SELECT id FROM catalog.products ON CONFLICT DO NOTHING',
    );
    await admin.query('ANALYZE catalog.products, catalog.stock, catalog.categories');
  }, 60_000);

  it('are listed in pages, the last published first, also with equal times', async () => {
    const [shopId, categoryId] = [shops[1]!, categoryIds[1]!];
    for (const [filter, count] of [
      [{ shopId }, 200],
      [{ categoryId }, 327],
      [{ shopId, categoryId }, 5],
    ] as [Filter, number][]) {
      const all = await published.list(filter, undefined, 1_000, soon());
      expect(all).toHaveLength(count);
      expect(await listAll(filter, 7)).toEqual(all);
      const times = all.map(({ publishedAt }) => publishedAt.getTime());
      expect(times).toEqual(times.toSorted((a, b) => b - a));
      for (const product of all) {
        if (filter.shopId) expect(product.shopId).toBe(shopId);
        if (filter.categoryId) expect(product.category!.id).toBe(categoryId);
      }
    }
  });

  it.each([
    ['catalog_products_public_idx', () => ({})],
    ['catalog_products_public_category_idx', () => ({ categoryId: categoryIds[2]! })],
    ['catalog_products_public_shop_idx', () => ({ shopId: shops[2]! })],
  ])(
    'use %s and read little more than a page',
    async (index, filter) => {
      const read = async () => {
        // Otherwise the repository's connection keeps its statistics for up to ten seconds.
        const { orm } = app.get(Database, { strict: false });
        await orm.execute(sql`SELECT pg_stat_force_next_flush()`);
        const { rows } = await admin.query<{ scans: number; rows: number }>(
          `SELECT idx_scan::int AS scans, idx_tup_read::int AS rows
         FROM pg_stat_user_indexes WHERE indexrelname = $1`,
          [index],
        );
        return rows[0]!;
      };
      const before = await read();
      const after = { at: new Date('2026-01-01T00:20:00Z'), id: randomUUID() };
      expect(await published.list(filter(), after, 21, soon())).toHaveLength(21);
      await expect
        .poll(async () => (await read()).scans, { timeout: 15_000 })
        .toBe(before.scans + 1);
      expect((await read()).rows - before.rows).toBeLessThan(50);
    },
    20_000,
  );
});
