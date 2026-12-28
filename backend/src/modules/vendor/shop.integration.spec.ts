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
import { PostgresShopRepository } from './infrastructure/postgres/postgres-shop.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let shops: PostgresShopRepository;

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
  shops = app.get(PostgresShopRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const details = (slug: string) => ({ name: 'Lúa Mới', slug, description: 'Bags.\nHats.' });
const create = (owner: string, slug: string) => shops.create(owner, details(slug), soon());
async function created(owner: string, slug: string) {
  const shop = await create(owner, slug);
  if (typeof shop === 'string') throw new Error(shop);
  return shop;
}
const isShop = (outcome: unknown) => typeof outcome === 'object';

describe('the vendor schema', () => {
  it('has its own history and no foreign keys to other modules, and is required at startup', async () => {
    await migrateUp(container.getConnectionUri());
    const history = await admin.query('SELECT 1 FROM vendor.drizzle_migrations');
    expect(history.rowCount).toBe(3);
    const keys = await admin.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'vendor'::regnamespace
       AND (SELECT relnamespace FROM pg_class WHERE oid = confrelid) <> connamespace`,
    );
    expect(keys.rowCount).toBe(0);

    await admin.query('CREATE DATABASE without_vendor');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/without_vendor';
    await migrateUp(url.href);
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.query('DROP SCHEMA vendor CASCADE');
    await client.end();
    const incomplete = await newApp(url.href);
    await expect(incomplete.init()).rejects.toThrow('Vendor schema unavailable; run make migrate');
    await incomplete.close();
  });

  it.each([
    ['name_length', { name: '' }],
    ['name_length', { name: 'x'.repeat(51) }],
    ['slug_format', { slug: 'ab' }],
    ['slug_format', { slug: 'x'.repeat(51) }],
    ['slug_format', { slug: 'a--b' }],
    ['slug_format', { slug: 'lua-moi\n' }],
    ['description_length', { description: 'x'.repeat(501) }],
  ])('enforces %s for %j', async (constraint, change) => {
    const row = { ...details('checked'), ...change };
    const insert = admin.query(
      `INSERT INTO vendor.shops (owner_id, name, slug, description, submitted_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, now(), now(), now())`,
      [row.name, row.slug, row.description],
    );
    await expect(insert).rejects.toThrow(`vendor_shops_${constraint}`);
  });
});

describe('shops with PostgreSQL', () => {
  it('creates, finds, and changes only the given details of the own shop', async () => {
    const [owner, other] = [randomUUID(), randomUUID()];
    const shop = await created(owner, 'first-shop');
    expect(shop).toMatchObject({ ...details('first-shop'), status: 'pending' });
    expect(shop.updatedAt).toEqual(shop.createdAt);
    const bystander = await created(other, 'bystander');
    expect(await shops.findByOwner(owner, soon())).toEqual(shop);
    expect(await shops.findByOwner(randomUUID(), soon())).toBeUndefined();

    const changed = await shops.update(owner, { name: 'Renamed' }, soon());
    expect(changed).toEqual({ ...shop, name: 'Renamed', updatedAt: expect.any(Date) });
    expect((changed as typeof shop).updatedAt.getTime()).toBeGreaterThan(shop.createdAt.getTime());
    expect(await shops.findByOwner(owner, soon())).toEqual(changed);
    expect(await shops.findByOwner(other, soon())).toEqual(bystander);
    expect(await shops.update(randomUUID(), { name: 'x' }, soon())).toBe('shop_not_found');
  });

  it('refuses a second shop and a used slug', async () => {
    const [owner, other] = [randomUUID(), randomUUID()];
    await created(owner, 'taken');
    expect(await create(owner, 'another')).toBe('shop_exists');
    expect(await create(owner, 'taken')).toBe('shop_exists');
    expect(await create(other, 'taken')).toBe('slug_taken');
    await created(other, 'free');
    expect(await shops.update(other, { slug: 'taken' }, soon())).toBe('slug_taken');
    expect(await shops.update(owner, { slug: 'taken' }, soon())).toMatchObject({ slug: 'taken' });
    // A slug that its shop gave up can be used again.
    await shops.update(owner, { slug: 'moved' }, soon());
    expect(await shops.update(other, { slug: 'taken' }, soon())).toMatchObject({ slug: 'taken' });
  });

  it('lets one of many simultaneous applications win', async () => {
    const many = Array.from({ length: 10 }, (_, i) => i);
    const owner = randomUUID();
    const sameOwner = await Promise.all(many.map((i) => create(owner, `rush-${i}`)));
    expect(sameOwner.filter(isShop)).toHaveLength(1);
    expect(sameOwner.filter((outcome) => outcome === 'shop_exists')).toHaveLength(9);

    const sameSlug = await Promise.all(many.map(() => create(randomUUID(), 'popular')));
    expect(sameSlug.filter(isShop)).toHaveLength(1);
    expect(sameSlug.filter((outcome) => outcome === 'slug_taken')).toHaveLength(9);

    const owners = many.map(() => randomUUID());
    await Promise.all(owners.map((id, i) => created(id, `mover-${i}`)));
    const moves = await Promise.all(
      owners.map((id) => shops.update(id, { slug: 'wanted' }, soon())),
    );
    expect(moves.filter(isShop)).toHaveLength(1);
    expect(moves.filter((outcome) => outcome === 'slug_taken')).toHaveLength(9);
  });

  it('gives up on a blocked application without a later effect', async () => {
    const blocker = new Client({ connectionString: container.getConnectionUri() });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query(
      `INSERT INTO vendor.shops (owner_id, name, slug, description, submitted_at, created_at, updated_at)
       VALUES (gen_random_uuid(), 'x', 'blocked', 'x', now(), now(), now())`,
    );
    const owner = randomUUID();
    const waiting = shops.create(owner, details('blocked'), AbortSignal.timeout(200));
    await expect(waiting).rejects.toMatchObject({ code: 'database_unavailable' });
    await blocker.query('ROLLBACK');
    await blocker.end();
    // The same slug would have to wait for the abandoned application, had it survived.
    await created(randomUUID(), 'blocked');
    expect(await shops.findByOwner(owner, soon())).toBeUndefined();
  });
});
