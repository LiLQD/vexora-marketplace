import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { OrderPayments } from '../order/index.js';
import { CleanUpPayments } from './application/clean-up-payments.js';
import { ReceivePayment } from './application/receive-payment.js';
import { StartPayment } from './application/start-payment.js';
import { ViewPayments } from './application/view-payments.js';
import { PaymentCleanupTimer } from './delivery/schedule/payment-cleanup.timer.js';
import { PostgresPaymentRepository } from './infrastructure/postgres/postgres-payment.repository.js';
import { signatureOf } from './infrastructure/provider/simulated-provider.js';

const SECRET = 'a secret of at least 32 characters';
let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let starting: StartPayment;
let receiving: ReceivePayment;
let views: ViewPayments;
let payments: PostgresPaymentRepository;
let cleanup: CleanUpPayments;
let orders: OrderPayments;

const newApp = (url: string) => {
  const logger = createLogger('info', { write: () => undefined });
  const config = loadConfig({ DATABASE_URL: url, PAYMENT_WEBHOOK_SECRET: SECRET });
  return createApp(AppModule.forRoot(config, logger), logger);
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
  starting = app.get(StartPayment, { strict: false });
  receiving = app.get(ReceivePayment, { strict: false });
  views = app.get(ViewPayments, { strict: false });
  payments = app.get(PostgresPaymentRepository, { strict: false });
  cleanup = app.get(CleanUpPayments, { strict: false });
  orders = app.get(OrderPayments, { strict: false });
  // The tests decide when the cleanup runs.
  await app.get(PaymentCleanupTimer, { strict: false }).onModuleDestroy();
}, 90_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(10_000);
const TOTAL = 150_000;
const many = <T>(times: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => work(i)));
const outcomeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error) => error.code ?? error.message,
  );

/** An unpaid order. Its items do not matter here, except that every order has some. */
async function newOrder(expires = '30 minutes') {
  const buyer = randomUUID();
  const { rows } = await admin.query<{ id: string }>(
    `WITH added AS (
       INSERT INTO orders.orders
         (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug, recipient_name,
          recipient_phone, recipient_address, total, created_at, updated_at, expires_at)
       VALUES ($1, 'x', 'pending_payment', gen_random_uuid(), 'x', 'x', 'x', 'x', 'x', $2, now(),
         now(), now() + $3::interval) RETURNING id)
     INSERT INTO orders.items SELECT id, gen_random_uuid(), 0, 'x', $2, 1 FROM added
     RETURNING order_id AS id`,
    [buyer, TOTAL, expires],
  );
  return { id: rows[0]!.id, buyer };
}
type Order = Awaited<ReturnType<typeof newOrder>>;
const start = ({ id, buyer }: Order, key: string = randomUUID()) =>
  starting.start(buyer, { key, orderId: id }, soon());
/** What the provider sends. */
const report = (
  paymentId: string,
  {
    transaction = randomUUID() as string,
    status = 'succeeded',
    amount = TOTAL,
    secret = SECRET,
  } = {},
) => {
  const message = { payment_id: paymentId, transaction_id: transaction, status, amount };
  const body = Buffer.from(JSON.stringify(message));
  return receiving.receive(body, signatureOf(secret, body), soon());
};
const orderState = async ({ id }: Order) =>
  (await admin.query('SELECT status FROM orders.orders WHERE id = $1', [id])).rows[0].status;
const cancelOrder = ({ id }: Order) =>
  admin.query(
    `UPDATE orders.orders SET status = 'cancelled', cancel_reason = 'expired'
     WHERE id = $1 AND status = 'pending_payment'`,
    [id],
  );
const statusOf = async ({ buyer }: Order, paymentId: string) =>
  (await views.find(buyer, paymentId, soon())).status;
const clean = () => cleanup.run(new AbortController().signal);

/** Makes the next call fail, with or without its effect, like a crash or a lost answer. */
function breakOnce(target: object, method: string, when: 'before' | 'after') {
  const methods = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = methods[method]!.bind(target);
  vi.spyOn(methods, method).mockImplementationOnce(async (...args) => {
    if (when === 'after') await real(...args);
    throw new Error('crash');
  });
}

it('has its own schema without foreign keys, and needs it at startup', async () => {
  await migrateUp(container.getConnectionUri());
  expect((await admin.query('SELECT 1 FROM payments.drizzle_migrations')).rowCount).toBe(1);
  const keys = await admin.query(
    `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'payments'::regnamespace`,
  );
  expect(keys.rowCount).toBe(0);

  await admin.query('CREATE DATABASE without_payments');
  const url = new URL(container.getConnectionUri());
  url.pathname = '/without_payments';
  await migrateUp(url.href);
  const client = new Client({ connectionString: url.href });
  await client.connect();
  await client.query('DROP SCHEMA payments CASCADE');
  await client.end();
  const incomplete = await newApp(url.href);
  await expect(incomplete.init()).rejects.toThrow('Payment schema unavailable; run make migrate');
  await incomplete.close();
});

describe('starting payments with PostgreSQL', () => {
  it('has one open payment for each order, also when asked many times at once', async () => {
    const order = await newOrder();
    const key = randomUUID();
    const started = await many(12, (i) => start(order, i % 2 ? key : randomUUID()));
    expect(new Set(started.map(({ id }) => id)).size).toBe(1);
    const [payment] = started;
    expect(payment).toMatchObject({ orderId: order.id, amount: TOTAL, status: 'pending' });
    expect(await views.find(order.buyer, payment!.id, soon())).toEqual(payment);
    expect(await outcomeOf(views.find(randomUUID(), payment!.id, soon()))).toBe(
      'payment_not_found',
    );
    expect(await start(order)).toEqual(payment);
    const stranger = { ...order, buyer: randomUUID() };
    expect(await outcomeOf(start(stranger))).toBe('order_not_found');
  });

  it('allows another payment only after a failed one', async () => {
    const order = await newOrder();
    const key = randomUUID();
    const first = await start(order, key);
    await report(first.id, { status: 'failed' });
    // The key still belongs to the failed payment.
    expect(await start(order, key)).toMatchObject({ id: first.id, status: 'failed' });
    const second = await start(order);
    expect(second.id).not.toBe(first.id);
    // The money is here, but the order does not know it yet.
    breakOnce(orders, 'confirm', 'before');
    expect(await outcomeOf(report(second.id))).toBe('crash');
    expect(await start(order)).toMatchObject({ id: second.id, status: 'received' });
    await clean();
    expect(await outcomeOf(start(order))).toBe('order_not_payable');
  });

  it('refuses orders that are cancelled or whose time is over', async () => {
    const [late, cancelled] = [await newOrder('-1 second'), await newOrder()];
    await cancelOrder(cancelled);
    for (const order of [late, cancelled]) {
      expect(await outcomeOf(start(order))).toBe('order_not_payable');
    }
    const [one, other] = [await newOrder(), await newOrder()];
    const key = randomUUID();
    await start(one, key);
    const reused = start({ id: other.id, buyer: one.buyer }, key);
    expect(await outcomeOf(reused)).toBe('idempotency_key_reused');
  });
});

describe('receiving payments with PostgreSQL', () => {
  it('confirms the order once, however often and early the message arrives', async () => {
    const order = await newOrder();
    const { id } = await start(order);
    const transaction = randomUUID();
    const outcomes = await many(10, () => outcomeOf(report(id, { transaction })));
    expect(new Set(outcomes)).toEqual(new Set(['ok']));
    expect(await orderState(order)).toBe('confirmed');
    expect(await views.find(order.buyer, id, soon())).toMatchObject({
      status: 'paid',
      receivedAmount: TOTAL,
    });
    // A late message about a failure changes nothing, nor does a late cleanup.
    await report(id, { status: 'failed' });
    await payments.settle(id, 'refund_due', soon());
    expect(await statusOf(order, id)).toBe('paid');
  });

  it('believes money that arrives after a failure', async () => {
    const order = await newOrder();
    const { id } = await start(order);
    await report(id, { status: 'failed' });
    expect(await orderState(order)).toBe('pending_payment');
    await report(id);
    expect([await statusOf(order, id), await orderState(order)]).toEqual(['paid', 'confirmed']);
  });

  it('confirms nothing for forged messages, other amounts, or known transactions', async () => {
    const order = await newOrder();
    const { id } = await start(order);
    expect(await outcomeOf(report(id, { secret: 'x'.repeat(32) }))).toBe('invalid_signature');
    expect(await outcomeOf(report(randomUUID()))).toBe('payment_not_found');
    expect(await statusOf(order, id)).toBe('pending');

    const paid = await newOrder();
    const transaction = randomUUID();
    const paidId = (await start(paid)).id;
    await report(paidId, { transaction });
    // The same money cannot pay twice, and a payment cannot get other money.
    expect(await outcomeOf(report(id, { transaction }))).toBe('transaction_conflict');
    expect(await outcomeOf(report(paidId))).toBe('transaction_conflict');
    expect(await outcomeOf(report(paidId, { transaction, amount: 1 }))).toBe(
      'transaction_conflict',
    );
    expect(await statusOf(order, id)).toBe('pending');

    await report(id, { amount: TOTAL - 1 });
    expect(await views.find(order.buyer, id, soon())).toMatchObject({
      status: 'refund_due',
      receivedAmount: TOTAL - 1,
    });
    expect(await orderState(order)).toBe('pending_payment');
    // The order can still be paid in full.
    const again = await start(order);
    await report(again.id);
    expect(await orderState(order)).toBe('confirmed');
  });

  it('lets one of several payments pay, and owes back the others', async () => {
    for (let round = 0; round < 5; round++) {
      const order = await newOrder();
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const { id } = await start(order);
        ids.push(id);
        await report(id, { status: 'failed' });
      }
      const outcomes = await Promise.all(ids.map((id) => outcomeOf(report(id))));
      expect(new Set(outcomes)).toEqual(new Set(['ok']));
      const states = await Promise.all(ids.map((id) => statusOf(order, id)));
      expect(states.toSorted()).toEqual(['paid', 'refund_due', 'refund_due', 'refund_due']);
      expect(await orderState(order)).toBe('confirmed');
    }
  });

  it('accepts late money until the order is cancelled, also at the same time', async () => {
    const late = await newOrder();
    const { id } = await start(late);
    await admin.query(
      `UPDATE orders.orders SET expires_at = now() - interval '1 minute'
      WHERE id = $1`,
      [late.id],
    );
    await report(id);
    expect([await statusOf(late, id), await orderState(late)]).toEqual(['paid', 'confirmed']);

    const cancelled = await newOrder();
    const tooLate = await start(cancelled);
    await cancelOrder(cancelled);
    await report(tooLate.id);
    expect(await statusOf(cancelled, tooLate.id)).toBe('refund_due');

    const all = await many(20, async () => {
      const order = await newOrder();
      return { order, payment: (await start(order)).id };
    });
    await Promise.all(all.flatMap(({ order, payment }) => [report(payment), cancelOrder(order)]));
    for (const { order, payment } of all) {
      const expected = (await orderState(order)) === 'confirmed' ? 'paid' : 'refund_due';
      expect(await statusOf(order, payment)).toBe(expected);
    }
  });

  it('settles the payment after a crash at any step', async () => {
    const crashes = [
      () => breakOnce(payments, 'record', 'after'),
      () => breakOnce(orders, 'confirm', 'before'),
      () => breakOnce(orders, 'confirm', 'after'),
      () => breakOnce(payments, 'settle', 'before'),
    ];
    for (const crash of crashes) {
      for (const repair of ['cleanup', 'message', 'both']) {
        const order = await newOrder();
        const { id } = await start(order);
        const transaction = randomUUID();
        crash();
        expect(await outcomeOf(report(id, { transaction }))).toBe('crash');
        expect(await statusOf(order, id)).toBe('received');
        expect((await payments.findUnsettled(10, soon())).map((found) => found.id)).toEqual([id]);
        await Promise.all([
          repair !== 'message' && clean(),
          repair !== 'cleanup' && report(id, { transaction }),
        ]);
        expect([await statusOf(order, id), await orderState(order)]).toEqual(['paid', 'confirmed']);
        expect(await clean()).toEqual({ settled: 0, failures: [], more: false });
      }
    }
    // The order was cancelled before the cleanup came.
    const order = await newOrder();
    const { id } = await start(order);
    breakOnce(orders, 'confirm', 'before');
    expect(await outcomeOf(report(id))).toBe('crash');
    await cancelOrder(order);
    await clean();
    expect(await statusOf(order, id)).toBe('refund_due');
  });
});
