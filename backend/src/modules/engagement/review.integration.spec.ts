import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { Database } from '../../shared/database/database.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { PublicNames } from '../iam/index.js';
import { CompletedPurchases } from '../order/index.js';
import { PostgresReviewRepository } from './infrastructure/postgres/postgres-review.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let reviews: PostgresReviewRepository;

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
  reviews = app.get(PostgresReviewRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
async function save(buyer: string, product: string, rating = 5, text = 'Tốt') {
  const saved = await reviews.save(buyer, product, { rating, text }, soon());
  if (saved === 'review_hidden') throw new Error('The review is hidden');
  return saved;
}
const list = (product: string, limit = 100) => reviews.list(product, undefined, limit, soon());

describe('the engagement schema', () => {
  it('has its own history and no foreign keys to other modules, and is required at startup', async () => {
    await migrateUp(container.getConnectionUri());
    const history = await admin.query('SELECT 1 FROM engagement.drizzle_migrations');
    expect(history.rowCount).toBe(2);
    const keys = await admin.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'engagement'::regnamespace
       AND (SELECT relnamespace FROM pg_class WHERE oid = confrelid) <> connamespace`,
    );
    expect(keys.rowCount).toBe(0);

    await admin.query('CREATE DATABASE without_engagement');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/without_engagement';
    await migrateUp(url.href);
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.query('DROP SCHEMA engagement CASCADE');
    await client.end();
    const incomplete = await newApp(url.href);
    await expect(incomplete.init()).rejects.toThrow(
      'Engagement schema unavailable; run make migrate',
    );
    await incomplete.close();
  });

  it('refuses ratings out of range', async () => {
    for (const rating of [0, 6]) {
      const insert = admin.query(
        `INSERT INTO engagement.reviews (buyer_id, product_id, rating, text, created_at, updated_at)
         VALUES (gen_random_uuid(), gen_random_uuid(), $1, '', now(), now())`,
        [rating],
      );
      await expect(insert).rejects.toThrow('engagement_reviews_rating_range');
    }
  });
});

describe('reviews with PostgreSQL', () => {
  it('belong to one buyer and one product', async () => {
    const [buyer, other, product, second] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const saved = await save(buyer, product, 4);
    expect(saved).toMatchObject({ rating: 4, text: 'Tốt', updatedAt: saved.createdAt });
    expect(await reviews.find(buyer, product, soon())).toEqual(saved);
    expect(await reviews.find(other, product, soon())).toBeUndefined();
    expect(await reviews.find(buyer, second, soon())).toBeUndefined();
    await reviews.remove(other, product, soon());
    await reviews.remove(buyer, second, soon());
    const { hiddenReason, ...visible } = saved;
    expect(hiddenReason).toBeNull();
    expect(await list(product)).toEqual([{ ...visible, buyerId: buyer }]);
    expect(await list(second)).toEqual([]);
    for (let attempt = 0; attempt < 2; attempt++) await reviews.remove(buyer, product, soon());
    expect(await reviews.find(buyer, product, soon())).toBeUndefined();
  });

  it('keep their place when edited, and a repeated request is not an edit', async () => {
    const [buyer, product] = [randomUUID(), randomUUID()];
    const { id } = await save(buyer, product, 4);
    const createdAt = new Date('2026-01-01T00:00:00Z');
    await admin.query(
      'UPDATE engagement.reviews SET created_at = $2, updated_at = $2 WHERE id = $1',
      [id, createdAt],
    );
    expect(await save(buyer, product, 4)).toMatchObject({ id, createdAt, updatedAt: createdAt });
    for (const [rating, text] of [
      [3, 'Tốt'],
      [3, 'Tạm'],
    ] as const) {
      const edited = await save(buyer, product, rating, text);
      expect(edited).toMatchObject({ id, rating, text, createdAt });
      expect(edited.updatedAt.getTime()).toBeGreaterThan(createdAt.getTime());
      await admin.query('UPDATE engagement.reviews SET updated_at = $2 WHERE id = $1', [
        id,
        createdAt,
      ]);
    }
  });

  it('count once when they are sent many times at once', async () => {
    const [buyer, product] = [randomUUID(), randomUUID()];
    const saved = await Promise.all(
      Array.from({ length: 20 }, (_, i) => save(buyer, product, 1 + (i % 5))),
    );
    expect(new Set(saved.map(({ id }) => id)).size).toBe(1);
    expect(await list(product)).toHaveLength(1);
    expect(await reviews.summarize(product, soon())).toMatchObject({ count: 1 });
  });

  it('have an average with one decimal', async () => {
    const product = randomUUID();
    expect(await reviews.summarize(product, soon())).toEqual({ count: 0, average: null });
    for (const rating of [5, 5, 4]) await save(randomUUID(), product, rating);
    await save(randomUUID(), randomUUID(), 1);
    expect(await reviews.summarize(product, soon())).toEqual({ count: 3, average: 4.7 });
  });
});

describe('many reviews', () => {
  const products = Array.from({ length: 100 }, () => randomUUID());

  beforeAll(async () => {
    // Ten reviews of a product share each time.
    await admin.query(
      `INSERT INTO engagement.reviews (buyer_id, product_id, rating, text, created_at, updated_at)
       SELECT gen_random_uuid(), ($1::uuid[])[1 + n % 100], 1 + n % 5, 'x',
         '2026-01-01T00:00:00Z'::timestamptz + (n / 1000) * interval '1 second', now()
       FROM generate_series(1, 20000) AS n`,
      [products],
    );
    await admin.query('VACUUM ANALYZE engagement.reviews');
  }, 60_000);

  it('are listed in pages, the newest first, also with equal times', async () => {
    const product = products[1]!;
    const all = await list(product, 1_000);
    expect(all).toHaveLength(200);
    const isNewerFirst = all.every((review, i) => {
      const next = all[i + 1];
      if (!next) return true;
      const [a, b] = [review.createdAt.getTime(), next.createdAt.getTime()];
      return a > b || (a === b && review.id > next.id);
    });
    expect(isNewerFirst).toBe(true);
    const paged: typeof all = [];
    let page = await list(product, 7);
    while (page.length > 0) {
      paged.push(...page);
      const { createdAt: at, id } = page.at(-1)!;
      page = await reviews.list(product, { at, id }, 7, soon());
    }
    expect(paged).toEqual(all);
  });

  it('are read through the index', async () => {
    const read = async () => {
      // Otherwise the repository's connection keeps its statistics for up to ten seconds.
      const { orm } = app.get(Database, { strict: false });
      await orm.execute(sql`SELECT pg_stat_force_next_flush()`);
      const { rows } = await admin.query<{ scans: number; rows: number }>(
        `SELECT idx_scan::int AS scans, idx_tup_read::int AS rows
         FROM pg_stat_user_indexes WHERE indexrelname = 'engagement_reviews_product_idx'`,
      );
      return rows[0]!;
    };
    const before = await read();
    expect(await list(products[2]!, 21)).toHaveLength(21);
    expect(await reviews.summarize(products[2]!, soon())).toEqual({ count: 200, average: 3 });
    await expect.poll(async () => (await read()).scans, { timeout: 15_000 }).toBe(before.scans + 2);
    expect((await read()).rows - before.rows).toBeLessThan(250);
  }, 20_000);
});

describe('what other modules know', () => {
  async function order(buyer: string, product: string, status: string) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO orders.orders (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug,
         recipient_name, recipient_phone, recipient_address, total, created_at, updated_at,
         expires_at, completes_at, cancel_reason, refund_reason)
       VALUES ($1, gen_random_uuid()::text, $2, gen_random_uuid(), 'x', 'x', 'x', '0912345678', 'x',
         1000, now(), now(), now(), now(),
         CASE WHEN $2 = 'cancelled' THEN 'buyer' END, CASE WHEN $2 = 'refunded' THEN 'buyer' END)
       RETURNING id`,
      [buyer, status],
    );
    await admin.query(`INSERT INTO orders.items VALUES ($1, $2, 0, 'x', 1000, 1)`, [
      rows[0]!.id,
      product,
    ]);
  }

  it('is that only completed orders of the buyer count', async () => {
    const purchases = app.get(CompletedPurchases, { strict: false });
    const [buyer, other, product] = [randomUUID(), randomUUID(), randomUUID()];
    const has = (productId = product) => purchases.include(buyer, productId, soon());
    for (const status of [
      'placing',
      'abandoned',
      'pending_payment',
      'confirmed',
      'packing',
      'shipping',
      'delivered',
      'cancelled',
      'refunded',
    ]) {
      await order(buyer, product, status);
    }
    await order(other, product, 'completed');
    await order(buyer, randomUUID(), 'completed');
    expect(await has()).toBe(false);
    for (let times = 0; times < 2; times++) await order(buyer, product, 'completed');
    expect(await has()).toBe(true);
    expect(await has(randomUUID())).toBe(false);
  });

  it('is the names of active users only', async () => {
    const names = app.get(PublicNames, { strict: false });
    const user = async (name: string | null, status: string) => {
      const { rows } = await admin.query<{ id: string }>(
        `INSERT INTO iam.users (email, password_hash, status, email_verified_at, display_name)
         VALUES (gen_random_uuid() || '@example.com', 'x', $1, now(), $2) RETURNING id`,
        [status, name],
      );
      return rows[0]!.id;
    };
    const named = await user('An', 'active');
    const hidden = [await user(null, 'active'), await user('Binh', 'suspended')];
    hidden.push(await user('Chi', 'deactivated'), randomUUID());
    await user('Dung', 'active');
    expect(await names.findMany([named, ...hidden], soon())).toEqual(new Map([[named, 'An']]));
  });
});
