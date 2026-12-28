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
import type { ReservationItem } from './domain/reservation.js';
import { PostgresReservationRepository } from './infrastructure/postgres/postgres-reservation.repository.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let products: PostgresProductRepository;
let reservations: PostgresReservationRepository;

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
  reservations = app.get(PostgresReservationRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(10_000);
const SHOP = randomUUID();
const CATEGORY = 'cccccccc-0000-4000-8000-000000000000';
const DETAILS = {
  name: 'Túi vải',
  description: 'Handmade',
  price: vnd(150_000),
  categoryId: CATEGORY,
};

const setQuantity = (id: string, quantity: number, expected: number) =>
  products.setQuantity(SHOP, id, { quantity, expected }, soon());
async function newProduct(quantity: number, status: 'draft' | 'published' = 'published') {
  const created = await products.create(SHOP, DETAILS, soon());
  if (typeof created === 'string') throw new Error(created);
  const { id } = created;
  await products.update(SHOP, id, { status }, soon());
  expect(await setQuantity(id, quantity, 0)).toMatchObject({ stock: { quantity, reserved: 0 } });
  return id;
}
const reserve = (orderId: string, ...items: [productId: string, quantity: number][]) =>
  reservations.reserve(
    orderId,
    items.map(([productId, quantity]): ReservationItem => ({ productId, quantity })),
    soon(),
  );
const release = (orderId: string) => reservations.release(orderId, soon());
const ship = (orderId: string) => reservations.ship(orderId, soon());
const stockOf = async (id: string) => {
  const { quantity, reserved } = (await products.find(SHOP, id, soon()))!.stock;
  return [quantity, reserved];
};
const many = <T>(count: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, i) => work(i)));

describe('the quantity', () => {
  it('changes only from the expected value, and can be sent twice', async () => {
    const id = await newProduct(10);
    expect(await setQuantity(id, 30, 9)).toBe('stock_changed');
    expect(await stockOf(id)).toEqual([10, 0]);
    // The second time stands for a client that never saw the first answer.
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await setQuantity(id, 30, 10)).toMatchObject({ stock: { quantity: 30 } });
    }
    const other = products.setQuantity(randomUUID(), id, { quantity: 1, expected: 30 }, soon());
    expect(await other).toBeUndefined();
    expect(await stockOf(id)).toEqual([30, 0]);
  });

  it('never goes below what is reserved', async () => {
    const id = await newProduct(10);
    await reserve(randomUUID(), [id, 4]);
    expect(await setQuantity(id, 3, 10)).toBe('stock_reserved');
    expect(await setQuantity(id, 4, 10)).toMatchObject({ stock: { quantity: 4, reserved: 4 } });
    for (const change of ['quantity = 3', 'reserved = 5', 'reserved = -1']) {
      const update = admin.query(`UPDATE catalog.stock SET ${change} WHERE product_id = $1`, [id]);
      await expect(update).rejects.toThrow('catalog_stock_not_oversold');
    }
  });

  it('lets one of many simultaneous changes win', async () => {
    const id = await newProduct(0);
    const outcomes = await many(10, (i) => setQuantity(id, i + 1, 0));
    expect(outcomes.filter((outcome) => outcome === 'stock_changed')).toHaveLength(9);
  });
});

describe('reservations', () => {
  it('hold, release, and ship the items, and can be repeated', async () => {
    const [a, b] = [await newProduct(10), await newProduct(5)];
    const [shipped, released] = [randomUUID(), randomUUID()];
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await reserve(shipped, [a, 3], [b, 1])).toBe('reserved');
      expect(await reserve(released, [b, 4], [a, 2])).toBe('reserved');
    }
    expect(await stockOf(a)).toEqual([10, 5]);
    expect(await stockOf(b)).toEqual([5, 5]);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await release(released)).toBe('released');
      expect(await ship(shipped)).toBe('shipped');
    }
    expect(await stockOf(a)).toEqual([7, 0]);
    expect(await stockOf(b)).toEqual([4, 0]);

    expect(await release(shipped)).toBe('already_shipped');
    expect(await ship(released)).toBe('not_reserved');
    expect(await reserve(shipped, [a, 3], [b, 1])).toBe('order_closed');
    expect(await reserve(released, [a, 1])).toBe('order_closed');
    expect(await stockOf(a)).toEqual([7, 0]);
  });

  it('hold everything or nothing, and name what is short', async () => {
    const [plenty, few, draft] = [
      await newProduct(10),
      await newProduct(2),
      await newProduct(9, 'draft'),
    ];
    const unknown = randomUUID();
    const order = randomUUID();
    expect(await reserve(order, [plenty, 1], [few, 3], [draft, 1], [unknown, 1])).toEqual({
      short: [
        { productId: few, available: 2 },
        { productId: draft, available: 0 },
        { productId: unknown, available: 0 },
      ],
    });
    expect(await stockOf(plenty)).toEqual([10, 0]);
    expect(await ship(order)).toBe('not_reserved');
    // The same order may try again with less.
    expect(await reserve(order, [plenty, 1], [few, 2])).toBe('reserved');
    for (const items of [
      [[plenty, 1]],
      [
        [plenty, 2],
        [few, 2],
      ],
    ] as [string, number][][]) {
      expect(await reserve(order, ...items)).toBe('order_changed');
    }
    expect(await stockOf(plenty)).toEqual([10, 1]);
  });

  it('stay closed when the release comes first', async () => {
    const id = await newProduct(5);
    const order = randomUUID();
    expect(await release(order)).toBe('released');
    expect(await reserve(order, [id, 1])).toBe('order_closed');
    expect(await stockOf(id)).toEqual([5, 0]);
  });

  it('change nothing when a step fails', async () => {
    const id = await newProduct(5);
    const order = randomUUID();
    await admin.query(
      'ALTER TABLE catalog.stock ADD CONSTRAINT injected CHECK (reserved = 0) NOT VALID',
    );
    await expect(reserve(order, [id, 1])).rejects.toThrow('reserve stock failed');
    await admin.query('ALTER TABLE catalog.stock DROP CONSTRAINT injected');
    expect(await reserve(order, [id, 2])).toBe('reserved');
    expect(await stockOf(id)).toEqual([5, 2]);
  });
});

describe('simultaneous orders', () => {
  it('never oversell the last items', async () => {
    const id = await newProduct(10);
    const outcomes = await many(50, () => reserve(randomUUID(), [id, 1]));
    expect(outcomes.filter((outcome) => outcome === 'reserved')).toHaveLength(10);
    const short = { short: [{ productId: id, available: 0 }] };
    expect(outcomes.filter((outcome) => outcome !== 'reserved')).toEqual(Array(40).fill(short));
    expect(await stockOf(id)).toEqual([10, 10]);
  });

  it('with the same products in opposite order do not block each other', async () => {
    const [a, b, c] = [await newProduct(1_000), await newProduct(1_000), await newProduct(1_000)];
    const orders = await many(40, async (i) => {
      const order = randomUUID();
      const items: [string, number][] = [
        [a, 1],
        [b, 1],
        [c, 1],
      ];
      expect(await reserve(order, ...(i % 2 ? items : items.toReversed()))).toBe('reserved');
      return order;
    });
    await many(40, (i) => (i % 2 ? release(orders[i]!) : ship(orders[i]!)));
    for (const id of [a, b, c]) expect(await stockOf(id)).toEqual([980, 0]);
  });

  it('count a repeated call once', async () => {
    const id = await newProduct(100);
    await many(8, async () => {
      const order = randomUUID();
      const outcomes = await many(5, () => reserve(order, [id, 2]));
      expect(outcomes).toEqual(Array(5).fill('reserved'));
    });
    expect(await stockOf(id)).toEqual([100, 16]);
  });

  it('either release or ship an order', async () => {
    const id = await newProduct(100);
    const results = await many(12, async (i) => {
      const order = randomUUID();
      await reserve(order, [id, 1]);
      const work = [() => release(order), () => ship(order)];
      return Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
    });
    const shipped = results.filter((outcomes) => outcomes.includes('shipped'));
    for (const outcomes of results) {
      const other = outcomes.includes('shipped') ? 'already_shipped' : 'not_reserved';
      expect(outcomes).toContain(other);
    }
    expect(await stockOf(id)).toEqual([100 - shipped.length, 0]);
  });

  it('hold nothing after a release at the same moment', async () => {
    const id = await newProduct(100);
    await many(12, async (i) => {
      const order = randomUUID();
      const work = [() => reserve(order, [id, 1]), () => release(order)];
      await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
    });
    expect(await stockOf(id)).toEqual([100, 0]);
  });

  it('and a seller who takes stock away never promise the same item', async () => {
    await many(12, async (i) => {
      const id = await newProduct(1);
      const work = [() => reserve(randomUUID(), [id, 1]), () => setQuantity(id, 0, 1)];
      const results = await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      const [reserved, taken] = i % 2 ? results : results.toReversed();
      if (reserved === 'reserved') {
        expect(taken).toBe('stock_reserved');
        expect(await stockOf(id)).toEqual([1, 1]);
      } else {
        expect(await stockOf(id)).toEqual([0, 0]);
      }
    });
  });
});
