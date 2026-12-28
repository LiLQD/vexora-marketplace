import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { vnd } from '../../shared/money/vnd.js';
import { PostgresCategoryRepository } from './infrastructure/postgres/postgres-category.repository.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let categories: PostgresCategoryRepository;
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
  products = app.get(PostgresProductRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const SHOP = randomUUID();
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const DETAILS = { name: 'Túi vải', description: 'Handmade', price: vnd(150_000) };

let count = 0;
async function newCategory(name = `Category ${++count}`) {
  const created = await categories.create({ name, slug: `slug-${randomUUID()}` }, soon());
  if (typeof created === 'string') throw new Error(created);
  return created;
}
async function newProduct(categoryId?: string) {
  const details = { ...DETAILS, ...(categoryId && { categoryId }) };
  const created = await products.create(SHOP, details, soon());
  if (typeof created === 'string') throw new Error(created);
  return created;
}
const update = (id: string, changes: Parameters<typeof products.update>[2]) =>
  products.update(SHOP, id, changes, soon());
const find = async (id: string) => (await products.find(SHOP, id, soon()))!;
const remove = (id: string) => categories.delete(id, soon());
const many = <T>(times: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => work(i)));

describe('categories', () => {
  it('are listed in the order of the Vietnamese alphabet', async () => {
    for (const name of ['Giày', 'Đồng hồ', 'Du lịch', 'điện thoại', 'Dép', 'Áo', 'Balo']) {
      await newCategory(name);
    }
    const listed = await categories.list(soon());
    expect(listed.map(({ name }) => name)).toEqual([
      'Áo',
      'Balo',
      'Dép',
      'Du lịch',
      'điện thoại',
      'Đồng hồ',
      'Giày',
    ]);
  });

  it('never share a slug, or a name in any case', async () => {
    const { id, slug } = await newCategory('Đồ chơi');
    expect(await categories.create({ name: 'Other', slug }, soon())).toBe('slug_taken');
    expect(await categories.create({ name: 'ĐỒ CHƠI', slug: 'toys' }, soon())).toBe('name_taken');
    const other = await newCategory('Sách');
    expect(await categories.rename(other.id, 'đồ chơi', soon())).toBe('name_taken');
    // Its own name in another case is no conflict.
    expect(await categories.rename(id, 'Đồ Chơi', soon())).toEqual({ id, slug, name: 'Đồ Chơi' });
    expect(await categories.rename(UNKNOWN, 'New', soon())).toBeUndefined();
  });

  it('are created once by many simultaneous admins', async () => {
    const slugs = await many(10, (i) =>
      categories.create({ name: `Same slug ${i}`, slug: 'same-slug' }, soon()),
    );
    expect(slugs.filter((outcome) => outcome === 'slug_taken')).toHaveLength(9);
    const names = await many(10, (i) =>
      categories.create({ name: 'Same name', slug: `same-name-${i}` }, soon()),
    );
    expect(names.filter((outcome) => outcome === 'name_taken')).toHaveLength(9);
  });

  it.each([
    ['name_length', '', 'fine'],
    ['name_length', 'x'.repeat(61), 'fine'],
    ['slug_format', 'Fine', 'Not-Fine'],
    ['slug_format', 'Fine', 'no'],
  ])('are protected by %s', async (constraint, name, slug) => {
    const insert = admin.query(
      `INSERT INTO catalog.categories (name, slug, created_at, updated_at)
       VALUES ($1, $2, now(), now())`,
      [name, slug],
    );
    await expect(insert).rejects.toThrow(`catalog_categories_${constraint}`);
  });
});

describe('the category of a product', () => {
  it('can be chosen and replaced, and follows a new name', async () => {
    const [first, second] = [await newCategory(), await newCategory()];
    const { id, category } = await newProduct();
    expect(category).toBeNull();
    expect(await update(id, { categoryId: first.id })).toMatchObject({ category: first });
    expect(await update(id, { categoryId: second.id })).toMatchObject({ category: second });
    await categories.rename(second.id, 'Renamed', soon());
    expect((await find(id)).category).toEqual({ ...second, name: 'Renamed' });
    const [listed] = await products.list(SHOP, undefined, 1, soon());
    expect(listed!.category).toEqual({ ...second, name: 'Renamed' });
  });

  it('must exist', async () => {
    const { id } = await newProduct();
    expect(await update(id, { name: 'Lost', categoryId: UNKNOWN })).toBe('category_not_found');
    expect(await find(id)).toMatchObject({ name: DETAILS.name, category: null });
    const details = { ...DETAILS, categoryId: UNKNOWN };
    expect(await products.create(SHOP, details, soon())).toBe('category_not_found');
    // Another shop learns nothing about the product.
    const other = products.update(randomUUID(), id, { categoryId: UNKNOWN }, soon());
    expect(await other).toBeUndefined();
  });

  it('is needed to publish, but not to take back', async () => {
    const { id } = await newProduct();
    expect(await update(id, { status: 'published' })).toBe('category_required');
    expect(await find(id)).toMatchObject({ status: 'draft' });
    expect(await update(id, { status: 'draft' })).toMatchObject({ status: 'draft' });
    await update(id, { categoryId: (await newCategory()).id });
    expect(await update(id, { status: 'published' })).toMatchObject({ status: 'published' });
    expect(await update(UNKNOWN, { status: 'published' })).toBeUndefined();
  });

  it('may be missing in products published before categories existed', async () => {
    const { id } = await newProduct();
    await admin.query(
      `UPDATE catalog.products SET status = 'published', published_at = now() WHERE id = $1`,
      [id],
    );
    const edited = await update(id, { name: 'Corrected' });
    expect(edited).toMatchObject({ name: 'Corrected', status: 'published', category: null });
    await update(id, { status: 'draft' });
    expect(await update(id, { status: 'published' })).toBe('category_required');
  });
});

describe('deleting a category', () => {
  it('works only while no product uses it', async () => {
    const [used, other] = [await newCategory(), await newCategory()];
    const { id } = await newProduct(used.id);
    expect(await remove(used.id)).toBe('category_in_use');
    expect((await find(id)).category).toEqual(used);
    await update(id, { categoryId: other.id });
    expect(await remove(used.id)).toBe('deleted');
    expect(await remove(used.id)).toBe('category_not_found');
  });

  it('and choosing it at the same moment never both succeed', async () => {
    await many(20, async (i) => {
      const { id: categoryId } = await newCategory();
      const { id } = await newProduct();
      const choose = () =>
        i % 4 < 2
          ? update(id, { categoryId })
          : products.create(SHOP, { ...DETAILS, categoryId }, soon());
      const work = [choose, () => remove(categoryId)];
      const results = await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      const [chosen, removed] = i % 2 ? results : results.toReversed();
      if (removed === 'deleted') expect(chosen).toBe('category_not_found');
      else {
        expect(removed).toBe('category_in_use');
        expect(chosen).toMatchObject({ category: { id: categoryId } });
      }
    });
  });
});
