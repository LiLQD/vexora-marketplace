import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { Baskets } from '../cart/index.js';
import { StockReservations } from '../catalog/index.js';
import { CancelOrder } from './application/cancel-order.js';
import { CleanUpOrders } from './application/clean-up-orders.js';
import { PlaceOrder } from './application/place-order.js';
import { ViewOrders } from './application/view-orders.js';
import { OrderCleanupTimer } from './delivery/schedule/order-cleanup.timer.js';
import { PostgresOrderRepository } from './infrastructure/postgres/postgres-order.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let checkout: PlaceOrder;
let views: ViewOrders;
let orders: PostgresOrderRepository;
let cancellation: CancelOrder;
let cleanup: CleanUpOrders;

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
  checkout = app.get(PlaceOrder, { strict: false });
  views = app.get(ViewOrders, { strict: false });
  orders = app.get(PostgresOrderRepository, { strict: false });
  cancellation = app.get(CancelOrder, { strict: false });
  cleanup = app.get(CleanUpOrders, { strict: false });
  // The tests decide when the cleanup runs.
  await app.get(OrderCleanupTimer, { strict: false }).onModuleDestroy();
}, 90_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(10_000);
const PRICE = 10_000;
const many = <T>(times: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => work(i)));

async function insert(sql: string, values: unknown[]): Promise<string> {
  return (await admin.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0]!.id;
}
/** An approved shop of an active owner. */
async function newShop() {
  const slug = `s-${randomUUID()}`;
  const ownerId = await insert(
    `INSERT INTO iam.users (email, password_hash, status, email_verified_at)
     VALUES ($1, 'x', 'active', now())`,
    [`${slug}@example.com`],
  );
  const id = await insert(
    `INSERT INTO vendor.shops
       (owner_id, name, slug, description, status, submitted_at, approved_at, created_at, updated_at)
     VALUES ($1, 'Shop', $2, 'x', 'approved', now(), now(), now(), now())`,
    [ownerId, slug],
  );
  return { id, slug, ownerId };
}
async function newProduct(shopId: string, quantity: number) {
  const slug = `c-${randomUUID()}`;
  const category = await insert(
    `INSERT INTO catalog.categories (name, slug, created_at, updated_at) VALUES ($1, $1, now(), now())`,
    [slug],
  );
  const id = await insert(
    `INSERT INTO catalog.products
       (shop_id, category_id, name, description, price, status, published_at, created_at, updated_at)
     VALUES ($1, $2, 'Túi', 'x', $3, 'published', now(), now(), now())`,
    [shopId, category, PRICE],
  );
  await admin.query(
    `INSERT INTO catalog.stock (product_id, quantity) VALUES ($1, $2)
     ON CONFLICT (product_id) DO UPDATE SET quantity = excluded.quantity`,
    [id, quantity],
  );
  return id;
}
async function fill(buyer: string, productId: string, quantity = 1) {
  await admin.query('INSERT INTO cart.carts VALUES ($1, now()) ON CONFLICT DO NOTHING', [buyer]);
  await admin.query(
    `INSERT INTO cart.items VALUES ($1, $2, 'Túi', $3, now(), now())
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3, updated_at = now()`,
    [buyer, productId, quantity],
  );
}
const cartOf = async (buyer: string) =>
  (
    await admin.query<{ product_id: string }>(
      'SELECT product_id FROM cart.items WHERE user_id = $1',
      [buyer],
    )
  ).rows.map((row) => row.product_id);
const reservedOf = async (productId: string) =>
  (
    await admin.query<{ reserved: number }>(
      'SELECT reserved FROM catalog.stock WHERE product_id = $1',
      [productId],
    )
  ).rows[0]!.reserved;
/** The states of all orders of a buyer, unfinished ones too. */
const statesOf = async (buyer: string) =>
  (
    await admin.query<{ status: string }>('SELECT status FROM orders.orders WHERE buyer_id = $1', [
      buyer,
    ])
  ).rows.map(({ status }) => status);

const request = (slug: string, total: number, key: string = randomUUID()) => ({
  key,
  shop: slug,
  recipientName: 'Nguyễn An',
  phone: '0912345678',
  address: '1 Lê Lợi, Huế',
  expectedTotal: total,
});
const place = (buyer: string, input: ReturnType<typeof request>) =>
  checkout.place(buyer, input, soon());
const outcomeOf = (work: Promise<{ id: string }>) =>
  work.then(
    ({ id }) => id,
    (error) => error.code ?? error.message,
  );

/** Makes the next call fail, with or without its effect, like a crash or a lost answer. */
function breakOnce<K extends string>(
  target: Record<K, (...args: never[]) => Promise<unknown>>,
  method: K,
) {
  return (when: 'before' | 'after') => {
    const real = target[method].bind(target);
    const broken = async (...args: never[]) => {
      if (when === 'after') await real(...args);
      throw new Error('crash');
    };
    vi.spyOn(target, method as never).mockImplementationOnce(broken as never);
  };
}

describe('the order schema', () => {
  it('has its own history and no foreign keys to other modules, and is required at startup', async () => {
    await migrateUp(container.getConnectionUri());
    const history = await admin.query('SELECT 1 FROM orders.drizzle_migrations');
    expect(history.rowCount).toBe(2);
    const keys = await admin.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'orders'::regnamespace
       AND (SELECT relnamespace FROM pg_class WHERE oid = confrelid) <> connamespace`,
    );
    expect(keys.rowCount).toBe(0);

    await admin.query('CREATE DATABASE without_orders');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/without_orders';
    await migrateUp(url.href);
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.query('DROP SCHEMA orders CASCADE');
    await client.end();
    const incomplete = await newApp(url.href);
    await expect(incomplete.init()).rejects.toThrow('Order schema unavailable; run make migrate');
    await incomplete.close();
  });

  it('gives existing unpaid orders time to pay when upgrading', async () => {
    await admin.query('CREATE DATABASE upgrade');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/upgrade';
    const old = new Client({ connectionString: url.href });
    await old.connect();
    // The migrations as they were before orders could expire.
    const folder = await mkdtemp(join(tmpdir(), 'vexora-migrations-'));
    await cp(resolve(import.meta.dirname, '../../../migrations/orders'), folder, {
      recursive: true,
    });
    const file = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(file, 'utf8')) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 1);
    await writeFile(file, JSON.stringify(journal));
    await migrate(drizzle({ client: old }), {
      migrationsFolder: folder,
      migrationsSchema: 'orders',
      migrationsTable: 'drizzle_migrations',
    });
    await rm(folder, { recursive: true });
    await old.query(
      `INSERT INTO orders.orders (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug,
         recipient_name, recipient_phone, recipient_address, total, created_at, updated_at)
       SELECT gen_random_uuid(), 'x', status, gen_random_uuid(), 'x', 'x', 'x', 'x', 'x', 1000,
         now() - interval '9 days', now() FROM unnest(ARRAY['pending_payment', 'placing']) AS status`,
    );
    await migrateUp(url.href);
    const { rows } = await old.query(
      `SELECT status, expires_at > now() + interval '29 minutes' AS in_time
       FROM orders.orders ORDER BY status`,
    );
    expect(rows).toEqual([
      { status: 'pending_payment', in_time: true },
      { status: 'placing', in_time: null },
    ]);
    await old.end();
  });
});

describe('checkout with PostgreSQL', () => {
  it('orders one shop, keeps the rest of the cart, and keeps its own copies', async () => {
    const [shop, other] = [await newShop(), await newShop()];
    // Mixed, so that neither the IDs nor the way the rows are stored give this order.
    const ids = await many(3, () => newProduct(shop.id, 5));
    const [cap, hat, bag] = ids.toSorted() as [string, string, string];
    const elsewhere = await newProduct(other.id, 5);
    const buyer = randomUUID();
    await fill(buyer, hat, 1);
    await fill(buyer, elsewhere, 1);
    await fill(buyer, bag, 2);
    await fill(buyer, cap, 1);
    const placed = await place(buyer, request(shop.slug, 4 * PRICE));
    expect(await cartOf(buyer)).toEqual([elsewhere]);
    expect([await reservedOf(bag), await reservedOf(hat), await reservedOf(elsewhere)]).toEqual([
      2, 1, 0,
    ]);

    await admin.query(`UPDATE catalog.products SET name = 'New', price = 1000 WHERE id = $1`, [
      bag,
    ]);
    await admin.query(`UPDATE vendor.shops SET name = 'New' WHERE id = $1`, [shop.id]);
    // Stored in another order, which would show a missing sort. An update would not move the row.
    await admin.query(
      `WITH moved AS (DELETE FROM orders.items WHERE order_id = $1 AND position = 0 RETURNING *)
       INSERT INTO orders.items SELECT * FROM moved`,
      [placed.id],
    );
    const found = await views.find(buyer, placed.id, soon());
    expect(found).toEqual(placed);
    expect(found).toMatchObject({
      status: 'pending_payment',
      shop: { id: shop.id, name: 'Shop', slug: shop.slug },
      items: [
        { productId: hat, name: 'Túi', price: PRICE, quantity: 1 },
        { productId: bag, name: 'Túi', price: PRICE, quantity: 2 },
        { productId: cap, name: 'Túi', price: PRICE, quantity: 1 },
      ],
      total: 4 * PRICE,
      recipient: { name: 'Nguyễn An', phone: '0912345678', address: '1 Lê Lợi, Huế' },
    });
  });

  it('places one order when the same request arrives many times at once', async () => {
    const shop = await newShop();
    const product = await newProduct(shop.id, 50);
    const buyer = randomUUID();
    await fill(buyer, product, 2);
    const input = request(shop.slug, 2 * PRICE);
    const ids = await many(20, async () => (await place(buyer, input)).id);
    expect(new Set(ids).size).toBe(1);
    expect(await statesOf(buyer)).toEqual(['pending_payment']);
    expect(await reservedOf(product)).toBe(2);
    expect(await cartOf(buyer)).toEqual([]);
    // The key belongs to this buyer only.
    const another = randomUUID();
    await fill(another, product, 2);
    expect((await place(another, input)).id).not.toBe(ids[0]);
  });

  it('never sells more than there is, and leaves nothing behind for the others', async () => {
    const shop = await newShop();
    const [scarce, plenty] = [await newProduct(shop.id, 5), await newProduct(shop.id, 100)];
    const buyers = Array.from({ length: 12 }, () => randomUUID());
    for (const buyer of buyers) {
      await fill(buyer, scarce);
      await fill(buyer, plenty);
    }
    // Everyone sends the request twice at once, so refusals of one order also meet each other.
    const outcomes = await Promise.all(
      buyers.map(async (buyer) => {
        const input = request(shop.slug, 2 * PRICE);
        return many(2, () => outcomeOf(place(buyer, input)));
      }),
    );
    const isRefused = (outcome: string) => outcome === 'not_enough_stock';
    const winners = buyers.filter((_, i) => !outcomes[i]!.every(isRefused));
    expect(winners).toHaveLength(5);
    expect([await reservedOf(scarce), await reservedOf(plenty)]).toEqual([5, 5]);
    for (const buyer of buyers) {
      const won = winners.includes(buyer);
      expect(await statesOf(buyer)).toEqual(won ? ['pending_payment'] : []);
      expect(await cartOf(buyer)).toHaveLength(won ? 0 : 2);
    }
    const held = await admin.query(
      `SELECT 1 FROM catalog.reservations r WHERE status = 'reserved'
       AND NOT EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = r.order_id)`,
    );
    expect(held.rowCount).toBe(0);
  });

  it('holds nothing when the same request was refused at the same time', async () => {
    const shop = await newShop();
    const product = await newProduct(shop.id, 5);
    const buyer = randomUUID();
    await fill(buyer, product);
    const stock = app.get(StockReservations, { strict: false });
    const reserve = stock.reserve.bind(stock);
    vi.spyOn(stock, 'reserve').mockImplementationOnce(async (orderId, ...rest) => {
      const outcome = await reserve(orderId, ...rest);
      // The other request found too little stock a moment earlier.
      await orders.moveTo(orderId, 'abandoned', soon());
      return outcome;
    });
    const input = request(shop.slug, PRICE);
    expect(await outcomeOf(place(buyer, input))).toBe('not_enough_stock');
    expect(await reservedOf(product)).toBe(0);
    expect(await statesOf(buyer)).toEqual([]);
  });

  it('lets the same key try again after a shortage', async () => {
    const shop = await newShop();
    const product = await newProduct(shop.id, 1);
    const [buyer, faster] = [randomUUID(), randomUUID()];
    await fill(buyer, product);
    await fill(faster, product);
    const input = request(shop.slug, PRICE);
    // The other buyer gets the last one after this buyer's order was saved.
    const stock = app.get(StockReservations, { strict: false });
    const reserve = stock.reserve.bind(stock);
    vi.spyOn(stock, 'reserve').mockImplementationOnce(async (...args) => {
      await place(faster, request(shop.slug, PRICE));
      return reserve(...args);
    });
    expect(await outcomeOf(place(buyer, input))).toBe('not_enough_stock');
    expect(await statesOf(buyer)).toEqual([]);
    expect(await cartOf(buyer)).toEqual([product]);
    await admin.query('UPDATE catalog.stock SET quantity = 2 WHERE product_id = $1', [product]);
    expect((await place(buyer, input)).status).toBe('pending_payment');
  });

  type Step = { name: string; fail: (when: 'before' | 'after') => void; hidden: boolean };
  const steps = (): Step[] => {
    const stock = app.get(StockReservations, { strict: false });
    const baskets = app.get(Baskets, { strict: false });
    return [
      { name: 'create', fail: breakOnce(orders, 'create'), hidden: true },
      { name: 'reserve', fail: breakOnce(stock, 'reserve'), hidden: true },
      { name: 'moveTo', fail: breakOnce(orders, 'moveTo'), hidden: true },
      { name: 'removeOrdered', fail: breakOnce(baskets, 'removeOrdered'), hidden: false },
    ];
  };

  it.each(
    [0, 1, 2, 3].flatMap((step) => [
      { step, when: 'before' as const },
      { step, when: 'after' as const },
    ]),
  )(
    'finishes after a crash $when step $step when the request is sent again',
    async ({ step, when }) => {
      const shop = await newShop();
      const product = await newProduct(shop.id, 5);
      const buyer = randomUUID();
      await fill(buyer, product, 2);
      const input = request(shop.slug, 2 * PRICE);
      const { fail, hidden, name } = steps()[step]!;
      fail(when);
      expect(await outcomeOf(place(buyer, input))).toBe('crash');
      const isPlaced = !hidden || (name === 'moveTo' && when === 'after');
      expect((await views.list(buyer, undefined, soon())).items).toHaveLength(isPlaced ? 1 : 0);

      const order = await place(buyer, input);
      expect(order.status).toBe('pending_payment');
      expect(await statesOf(buyer)).toEqual(['pending_payment']);
      expect(await reservedOf(product)).toBe(2);
      expect(await cartOf(buyer)).toEqual([]);
    },
  );

  it('cleans up after a crash while an order was being removed', async () => {
    const shop = await newShop();
    const product = await newProduct(shop.id, 5);
    const stock = app.get(StockReservations, { strict: false });
    const crashes = [
      () => breakOnce(stock, 'release')('before'),
      () => breakOnce(stock, 'release')('after'),
      () => breakOnce(orders, 'deleteAbandoned')('before'),
    ];
    for (const [i, crash] of crashes.entries()) {
      const buyer = randomUUID();
      await fill(buyer, product);
      const input = request(shop.slug, PRICE);
      vi.spyOn(stock, 'reserve').mockResolvedValueOnce({ short: [] });
      crash();
      expect(await outcomeOf(place(buyer, input))).toBe('crash');
      expect(await statesOf(buyer)).toEqual(['abandoned']);
      expect((await views.list(buyer, undefined, soon())).items).toEqual([]);
      expect((await place(buyer, input)).status).toBe('pending_payment');
      expect(await statesOf(buyer)).toEqual(['pending_payment']);
      expect(await reservedOf(product)).toBe(i + 1);
    }
  });

  it('gives stock back when the shop closed before the retry', async () => {
    const shop = await newShop();
    const product = await newProduct(shop.id, 5);
    const buyer = randomUUID();
    await fill(buyer, product);
    const input = request(shop.slug, PRICE);
    breakOnce(orders, 'moveTo')('before');
    expect(await outcomeOf(place(buyer, input))).toBe('crash');
    expect(await reservedOf(product)).toBe(1);
    await admin.query(`UPDATE iam.users SET status = 'suspended' WHERE id = $1`, [shop.ownerId]);
    expect(await outcomeOf(place(buyer, input))).toBe('nothing_to_order');
    expect(await reservedOf(product)).toBe(0);
    expect(await statesOf(buyer)).toEqual([]);
  });

  it('leaves the cart alone when it changed after the order', async () => {
    const shop = await newShop();
    const [again, changed] = [await newProduct(shop.id, 50), await newProduct(shop.id, 50)];
    const buyer = randomUUID();
    await fill(buyer, again, 2);
    await fill(buyer, changed, 1);
    const input = request(shop.slug, 3 * PRICE);
    // The quantity changes between reading the cart and saving the order.
    const create = orders.create.bind(orders);
    vi.spyOn(orders, 'create').mockImplementationOnce(async (...args) => {
      await fill(buyer, changed, 7);
      return create(...args);
    });
    const { id } = await place(buyer, input);
    expect(await cartOf(buyer)).toEqual([changed]);
    // The same product and quantity again, for a second order.
    await fill(buyer, again, 2);
    expect((await place(buyer, input)).id).toBe(id);
    expect((await cartOf(buyer)).toSorted()).toEqual([again, changed].toSorted());
  });
});

describe('ending orders with PostgreSQL', () => {
  const clean = () => cleanup.run(new AbortController().signal);
  /** An unpaid order for one item, whose product has five. */
  async function newOrder() {
    const shop = await newShop();
    const product = await newProduct(shop.id, 5);
    const buyer = randomUUID();
    await fill(buyer, product);
    const input = request(shop.slug, PRICE);
    const { id, expiresAt } = await place(buyer, input);
    return { id, buyer, product, input, expiresAt };
  }
  const age = (column: 'expires_at' | 'created_at', buyer: string, interval: string) =>
    admin.query(`UPDATE orders.orders SET ${column} = now() - $2::interval WHERE buyer_id = $1`, [
      buyer,
      interval,
    ]);
  const expectNothingHeldInVain = async () => {
    const held = await admin.query(
      `SELECT 1 FROM catalog.reservations r WHERE status = 'reserved' AND NOT EXISTS (
         SELECT 1 FROM orders.orders o WHERE o.id = r.order_id AND o.status <> 'cancelled')`,
    );
    expect(held.rowCount).toBe(0);
  };

  it('cancels once, also when asked many times at once', async () => {
    const { id, buyer, product, input, expiresAt } = await newOrder();
    const other = await newOrder();
    const minutes = (expiresAt!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30.1);
    const cancelled = await many(10, () => cancellation.cancel(buyer, id, soon()));
    for (const order of cancelled) {
      expect(order).toMatchObject({ id, status: 'cancelled', cancelReason: 'buyer' });
    }
    expect(await reservedOf(product)).toBe(0);
    // The key still belongs to the cancelled order.
    expect(await place(buyer, input)).toMatchObject({ id, status: 'cancelled' });
    expect(await reservedOf(product)).toBe(0);
    await expect(cancellation.cancel(buyer, other.id, soon())).rejects.toMatchObject({
      code: 'order_not_found',
    });
    expect(await reservedOf(other.product)).toBe(1);
  });

  it('never both cancels and pays an order', async () => {
    const all = await many(10, newOrder);
    await Promise.all(all.map(({ buyer }) => age('expires_at', buyer, '1 second')));
    await Promise.all([
      ...all.map(({ id }) => orders.moveTo(id, 'confirmed', soon())),
      ...all.map(({ buyer, id }) => outcomeOf(cancellation.cancel(buyer, id, soon()))),
      clean(),
      clean(),
    ]);
    for (const { buyer, product } of all) {
      const [state] = await statesOf(buyer);
      expect(['confirmed', 'cancelled']).toContain(state);
      expect(await reservedOf(product)).toBe(state === 'confirmed' ? 1 : 0);
    }
    const paid = await newOrder();
    await orders.moveTo(paid.id, 'confirmed', soon());
    await age('expires_at', paid.buyer, '1 day');
    await clean();
    expect(await outcomeOf(cancellation.cancel(paid.buyer, paid.id, soon()))).toBe(
      'order_not_cancellable',
    );
    // The cleanup found it just before it was paid.
    vi.spyOn(orders, 'findStale').mockResolvedValueOnce({
      overdue: [paid.id],
      unfinished: [paid.id],
      unreleased: [],
    });
    expect(await clean()).toMatchObject({ expired: 0, removed: 0 });
    expect(await statesOf(paid.buyer)).toEqual(['confirmed']);
    expect(await reservedOf(paid.product)).toBe(1);
  });

  it('releases the stock after a crash at any step of cancelling', async () => {
    const stock = app.get(StockReservations, { strict: false });
    for (const crash of [
      () => breakOnce(orders, 'cancel')('after'),
      () => breakOnce(stock, 'release')('before'),
      () => breakOnce(stock, 'release')('after'),
      () => breakOnce(orders, 'markStockReleased')('before'),
    ]) {
      const { id, buyer, product } = await newOrder();
      crash();
      expect(await outcomeOf(cancellation.cancel(buyer, id, soon()))).toBe('crash');
      expect(await statesOf(buyer)).toEqual(['cancelled']);
      expect((await orders.findStale(100, soon())).unreleased).toEqual([id]);
      expect(await clean()).toMatchObject({ released: 1, failures: [] });
      expect(await reservedOf(product)).toBe(0);
      expect((await orders.findStale(100, soon())).unreleased).toEqual([]);
    }
  });

  it('cancels overdue orders once, with several cleanups at once', async () => {
    const [overdue, current] = [await many(10, newOrder), await newOrder()];
    await Promise.all(overdue.map(({ buyer }) => age('expires_at', buyer, '1 second')));
    for (const { failures } of await many(3, clean)) expect(failures).toEqual([]);
    for (const { id, buyer, product } of overdue) {
      const order = await views.find(buyer, id, soon());
      expect(order).toMatchObject({ status: 'cancelled', cancelReason: 'expired' });
      expect(await reservedOf(product)).toBe(0);
    }
    expect(await statesOf(current.buyer)).toEqual(['pending_payment']);
    expect(await reservedOf(current.product)).toBe(1);
    // Cancelling again keeps the reason.
    const { buyer, id } = overdue[0]!;
    expect((await cancellation.cancel(buyer, id, soon())).cancelReason).toBe('expired');
  });

  /** The process stopped while it held the stock, before the order counted. */
  async function newUnfinished() {
    const shop = await newShop();
    const product = await newProduct(shop.id, 5);
    const buyer = randomUUID();
    await fill(buyer, product);
    const input = request(shop.slug, PRICE);
    breakOnce(orders, 'moveTo')('before');
    expect(await outcomeOf(place(buyer, input))).toBe('crash');
    return { buyer, product, input };
  }

  it('removes unfinished orders once nobody waits for them', async () => {
    const { buyer, product, input } = await newUnfinished();
    await age('created_at', buyer, '4 minutes');
    await clean();
    expect(await statesOf(buyer)).toEqual(['placing']);
    await age('created_at', buyer, '6 minutes');
    await clean();
    expect(await statesOf(buyer)).toEqual([]);
    expect(await reservedOf(product)).toBe(0);
    expect(await cartOf(buyer)).toEqual([product]);
    expect((await place(buyer, input)).status).toBe('pending_payment');
  });

  it('agrees with a request that comes back at the same time', async () => {
    const all: Awaited<ReturnType<typeof newUnfinished>>[] = [];
    for (let i = 0; i < 10; i++) all.push(await newUnfinished());
    await Promise.all(all.map(({ buyer }) => age('created_at', buyer, '1 hour')));
    const [, , ...outcomes] = await Promise.all([
      clean(),
      clean(),
      ...all.map(({ buyer, input }) => outcomeOf(place(buyer, input))),
    ]);
    for (const [i, { buyer, product }] of all.entries()) {
      const isRefused = outcomes[i] === 'not_enough_stock';
      expect(await statesOf(buyer)).toEqual(isRefused ? [] : ['pending_payment']);
      expect(await reservedOf(product)).toBe(isRefused ? 0 : 1);
    }
    await expectNothingHeldInVain();
  });
});

describe('orders with PostgreSQL', () => {
  const seed = (buyer: string, count: number, status = 'completed') =>
    admin.query(
      `WITH added AS (
         INSERT INTO orders.orders
           (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug, recipient_name,
            recipient_phone, recipient_address, total, created_at, updated_at, expires_at, cancel_reason)
         SELECT $1, gen_random_uuid(), $3::text, gen_random_uuid(), 'x', 'x', 'x', 'x', 'x', 1000,
           '2026-01-01T00:00:00.1236Z'::timestamptz + (n / 10) * interval '1 second', now(),
           now() + interval '1 hour', CASE WHEN $3::text = 'cancelled' THEN 'buyer' END
         FROM generate_series(1, $2::int) AS n RETURNING id)
       INSERT INTO orders.items SELECT id, gen_random_uuid(), 0, 'x', 1000, 1 FROM added`,
      [buyer, count, status],
    );

  it('are listed in pages, the newest first, also with equal times', async () => {
    const buyer = randomUUID();
    await seed(buyer, 45);
    await seed(buyer, 3, 'placing');
    await seed(buyer, 3, 'abandoned');
    await seed(randomUUID(), 5);
    // The index returns rows in order, which would hide a missing sort.
    const { rows } = await admin.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_orders_buyer_idx'`,
    );
    await admin.query('DROP INDEX orders.orders_orders_buyer_idx');
    const seen: { id: string; createdAt: Date }[] = [];
    let cursor: string | undefined;
    const sizes: number[] = [];
    do {
      const page = await views.list(buyer, cursor, soon());
      seen.push(...page.items);
      sizes.push(page.items.length);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    await admin.query(rows[0]!.indexdef);
    expect(sizes).toEqual([20, 20, 5]);
    expect(new Set(seen.map(({ id }) => id)).size).toBe(45);
    const sorted = seen.toSorted(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1),
    );
    expect(seen).toEqual(sorted);
  });

  it('hide unfinished orders and those of others', async () => {
    const buyer = randomUUID();
    for (const status of ['placing', 'abandoned', 'cancelled']) await seed(buyer, 1, status);
    const { rows } = await admin.query<{ id: string; status: string }>(
      'SELECT id, status FROM orders.orders WHERE buyer_id = $1',
      [buyer],
    );
    for (const { id, status } of rows) {
      const own = await orders.find(buyer, id, soon());
      expect(own?.status).toBe(status === 'cancelled' ? 'cancelled' : undefined);
      expect(await orders.find(randomUUID(), id, soon())).toBeUndefined();
    }
  });

  it('refuse state changes that are not allowed, also at the same time', async () => {
    const buyer = randomUUID();
    await seed(buyer, 1, 'pending_payment');
    const id = (await orders.list(buyer, undefined, 1, soon()))[0]!.id;
    expect(await orders.moveTo(id, 'shipping', soon())).toBe('pending_payment');
    await orders.deleteAbandoned(id, soon());
    const states = await many(10, (i) =>
      i % 2 ? orders.moveTo(id, 'confirmed', soon()) : orders.cancel(id, 'buyer', soon()),
    );
    expect(new Set(states).size).toBe(1);
    expect(await statesOf(buyer)).toEqual([states[0]]);
    expect(await orders.moveTo(randomUUID(), 'confirmed', soon())).toBeUndefined();
  });
});
