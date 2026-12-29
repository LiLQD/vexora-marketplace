import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { OrderPayments } from '../order/index.js';
import { CleanUpPayments } from './application/clean-up-payments.js';
import { ReceivePayment } from './application/receive-payment.js';
import { RefundOrder } from './application/refund-order.js';
import { StartPayment } from './application/start-payment.js';
import { ViewPayments } from './application/view-payments.js';
import { PaymentCleanupTimer } from './delivery/schedule/payment-cleanup.timer.js';
import { PostgresPaymentRepository } from './infrastructure/postgres/postgres-payment.repository.js';
import { signatureOf, SimulatedProvider } from './infrastructure/provider/simulated-provider.js';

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
let refunds: RefundOrder;
let provider: SimulatedProvider;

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
  refunds = app.get(RefundOrder, { strict: false });
  provider = app.get(SimulatedProvider, { strict: false });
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
  const [buyer, seller] = [randomUUID(), randomUUID()];
  const shop = await admin.query<{ id: string }>(
    `INSERT INTO vendor.shops
       (owner_id, name, slug, description, status, submitted_at, approved_at, created_at, updated_at)
     VALUES ($1, 'Shop', $2, 'x', 'approved', now(), now(), now(), now()) RETURNING id`,
    [seller, `s-${seller}`],
  );
  const { rows } = await admin.query<{ id: string }>(
    `WITH added AS (
       INSERT INTO orders.orders
         (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug, recipient_name,
          recipient_phone, recipient_address, total, created_at, updated_at, expires_at)
       VALUES ($1, 'x', 'pending_payment', $4, 'x', 'x', 'x', 'x', 'x', $2, now(),
         now(), now() + $3::interval) RETURNING id)
     INSERT INTO orders.items SELECT id, gen_random_uuid(), 0, 'x', $2, 1 FROM added
     RETURNING order_id AS id`,
    [buyer, TOTAL, expires, shop.rows[0]!.id],
  );
  return { id: rows[0]!.id, buyer, seller };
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
const nothing = { settled: 0, decided: 0, refunded: 0, failures: [], more: false };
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

it('has its own schema without foreign keys to others, and needs it at startup', async () => {
  await migrateUp(container.getConnectionUri());
  expect((await admin.query('SELECT 1 FROM payments.drizzle_migrations')).rowCount).toBe(3);
  const keys = await admin.query(
    `SELECT 1 FROM pg_constraint k JOIN pg_class t ON t.oid = k.confrelid
     WHERE k.contype = 'f' AND k.connamespace = 'payments'::regnamespace
       AND t.relnamespace <> k.connamespace`,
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
    const reused = start({ ...other, buyer: one.buyer }, key);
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
        expect(
          (await payments.findUnfinished(10, soon())).received.map((found) => found.id),
        ).toEqual([id]);
        await Promise.all([
          repair !== 'message' && clean(),
          repair !== 'cleanup' && report(id, { transaction }),
        ]);
        expect([await statusOf(order, id), await orderState(order)]).toEqual(['paid', 'confirmed']);
        expect(await clean()).toEqual(nothing);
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

describe('refunds with PostgreSQL', () => {
  // Earlier tests leave money that must go back.
  beforeEach(async () => {
    await clean();
  });
  async function paidOrder(state: 'confirmed' | 'packing' | 'shipping' = 'confirmed') {
    const order = await newOrder();
    const { id: payment } = await start(order);
    await report(payment);
    await admin.query('UPDATE orders.orders SET status = $2 WHERE id = $1', [order.id, state]);
    return { ...order, payment };
  }
  const refund = (by: 'buyer' | 'seller', order: Order) =>
    by === 'buyer'
      ? refunds.byBuyer(order.buyer, order.id, soon())
      : refunds.bySeller(order.seller, order.id, soon());
  const states = async (order: Order & { payment: string }) => [
    await statusOf(order, order.payment),
    await orderState(order),
  ];

  it('refund once, however often and by whom it is asked', async () => {
    const send = vi.spyOn(provider, 'refund');
    const order = await paidOrder();
    const both = await many(10, (i) => refund(i % 2 ? 'buyer' : 'seller', order));
    for (const payment of both) {
      expect(payment).toMatchObject({ id: order.payment, status: 'refund_due' });
    }
    expect(await states(order)).toEqual(['refund_due', 'refunded']);
    expect(send).not.toHaveBeenCalled();
    expect(await clean()).toEqual({ ...nothing, refunded: 1 });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatchObject({ paymentId: order.payment, amount: TOTAL });
    expect(await refund('buyer', order)).toMatchObject({ status: 'refunded' });
    expect(await clean()).toEqual(nothing);
    expect(await states(order)).toEqual(['refunded', 'refunded']);
    // An old message from the provider brings nothing back.
    await report(order.payment, { status: 'failed' });
    expect(await outcomeOf(report(order.payment))).toBe('transaction_conflict');
    expect(await states(order)).toEqual(['refunded', 'refunded']);
    expect(await outcomeOf(start(order))).toBe('order_not_payable');
  });

  it('are refused for strangers, and once it is too late', async () => {
    const [unpaid, packing, shipping] = [
      await newOrder(),
      await paidOrder('packing'),
      await paidOrder('shipping'),
    ];
    expect(await outcomeOf(refund('buyer', unpaid))).toBe('order_not_refundable');
    expect(await outcomeOf(refund('seller', unpaid))).toBe('order_not_found');
    for (const by of ['buyer', 'seller'] as const) {
      const stranger = { ...packing, buyer: unpaid.buyer, seller: unpaid.seller };
      expect(await outcomeOf(refund(by, stranger))).toBe('order_not_found');
      expect(await outcomeOf(refund(by, shipping))).toBe('order_not_refundable');
    }
    expect(await outcomeOf(refund('buyer', packing))).toBe('order_not_refundable');
    expect(await states(packing)).toEqual(['paid', 'packing']);
    expect(await states(shipping)).toEqual(['paid', 'shipping']);

    // The refused buyer does not get in the way of the seller.
    for (let round = 0; round < 10; round++) {
      const order = await paidOrder('packing');
      const [buyer, seller] = await Promise.all([
        outcomeOf(refund('buyer', order)),
        outcomeOf(refund('seller', order)),
      ]);
      expect(seller).toBe('ok');
      // The buyer may have come second, and then sees that it is refunded.
      expect(['ok', 'order_not_refundable']).toContain(buyer);
      expect(await states(order)).toEqual(['refund_due', 'refunded']);
    }
    await clean();
  });

  it('never keep the money of a refunded order, nor return that of a shipped one', async () => {
    const all = await many(15, () => paidOrder('packing'));
    const ship = ({ id }: Order) =>
      admin.query(
        `UPDATE orders.orders SET status = 'shipping' WHERE id = $1
        AND status = 'packing'`,
        [id],
      );
    await Promise.all([
      ...all.flatMap((order) => [outcomeOf(refund('seller', order)), ship(order)]),
      clean(),
      clean(),
    ]);
    await clean();
    for (const order of all) {
      const [payment, state] = await states(order);
      expect(payment).toBe(state === 'refunded' ? 'refunded' : 'paid');
      expect(['refunded', 'shipping']).toContain(state);
    }
  });

  it('return late, wrong, and additional money without being asked', async () => {
    const send = vi.spyOn(provider, 'refund');
    const order = await newOrder();
    const wrong = (await start(order)).id;
    await report(wrong, { amount: 1 });
    const failed = (await start(order)).id;
    await report(failed, { status: 'failed' });
    const paid = (await start(order)).id;
    await report(paid);
    await report(failed);
    // Nobody asked for these, so the order itself can still be refunded.
    for (const result of await many(3, clean)) expect(result.failures).toEqual([]);
    expect([await statusOf(order, wrong), await statusOf(order, failed)]).toEqual([
      'refunded',
      'refunded',
    ]);
    expect(await statusOf(order, paid)).toBe('paid');
    const sent = new Map(send.mock.calls.map(([debt]) => [debt.paymentId, debt.amount]));
    expect(sent).toEqual(
      new Map([
        [wrong, 1],
        [failed, TOTAL],
      ]),
    );
    await refund('buyer', order);
    expect(await statusOf(order, paid)).toBe('refund_due');
    await clean();
  });

  it('return money that arrives for an order that was refunded', async () => {
    const order = await newOrder();
    const failed = (await start(order)).id;
    await report(failed, { status: 'failed' });
    const paid = (await start(order)).id;
    await report(paid);
    await refund('buyer', order);
    await report(failed);
    expect(await statusOf(order, failed)).toBe('refund_due');
    expect(await orderState(order)).toBe('refunded');
    expect(await clean()).toEqual({ ...nothing, refunded: 2 });
  });

  it('are finished after a crash at any step', async () => {
    const crashes = [
      () => breakOnce(payments, 'requestRefund', 'after'),
      () => breakOnce(orders, 'refund', 'before'),
      () => breakOnce(orders, 'refund', 'after'),
      () => breakOnce(payments, 'decideRefund', 'before'),
    ];
    for (const crash of crashes) {
      for (const repair of ['cleanup', 'request', 'both']) {
        const order = await paidOrder('packing');
        crash();
        expect(await outcomeOf(refund('seller', order))).toBe('crash');
        expect(await statusOf(order, order.payment)).toBe('refunding');
        await Promise.all([
          repair !== 'request' && clean(),
          repair !== 'cleanup' && refund('seller', order),
        ]);
        await clean();
        expect(await states(order)).toEqual(['refunded', 'refunded']);
      }
    }
    // The order was shipped before the cleanup came.
    const shipped = await paidOrder('packing');
    breakOnce(orders, 'refund', 'before');
    expect(await outcomeOf(refund('seller', shipped))).toBe('crash');
    await admin.query(`UPDATE orders.orders SET status = 'shipping' WHERE id = $1`, [shipped.id]);
    expect(await clean()).toEqual({ ...nothing, decided: 1 });
    expect(await states(shipped)).toEqual(['paid', 'shipping']);
    // The money arrived, but the order was not told before the refund.
    const order = await newOrder();
    const { id } = await start(order);
    breakOnce(payments, 'settle', 'before');
    expect(await outcomeOf(report(id))).toBe('crash');
    expect(await refund('buyer', order)).toMatchObject({ id, status: 'refund_due' });
    await clean();
  });

  it('keep the first request, and take no other money while it waits', async () => {
    const order = await newOrder();
    const failed = (await start(order)).id;
    await report(failed, { status: 'failed' });
    const { id } = await start(order);
    await report(id);
    await admin.query(`UPDATE orders.orders SET status = 'packing' WHERE id = $1`, [order.id]);
    breakOnce(orders, 'refund', 'before');
    expect(await outcomeOf(refund('seller', order))).toBe('crash');
    await report(failed);
    expect(await statusOf(order, failed)).toBe('refund_due');
    // A late answer to a buyer does not decide about the seller's request.
    await payments.decideRefund(id, 'buyer', 'paid', soon());
    expect(await statusOf(order, id)).toBe('refunding');
    // The buyer could not refund this order, but finishes what the seller asked for.
    expect(await refund('buyer', order)).toMatchObject({ id, refundBy: 'seller' });
    expect(await orderState(order)).toBe('refunded');
  });

  it('are not changed by late answers, which would return money twice', async () => {
    const [kept, order] = [await paidOrder(), await paidOrder()];
    await payments.markRefunded(kept.payment, soon());
    expect(await statusOf(kept, kept.payment)).toBe('paid');
    await refund('buyer', order);
    await clean();
    for (const to of ['refund_due', 'paid'] as const) {
      await payments.decideRefund(order.payment, 'buyer', to, soon());
    }
    expect(await states(order)).toEqual(['refunded', 'refunded']);
    expect(await clean()).toEqual(nothing);
  });

  it('are refused for an order that only got the wrong amount', async () => {
    const order = await newOrder();
    await report((await start(order)).id, { amount: 1 });
    expect(await outcomeOf(refund('buyer', order))).toBe('order_not_refundable');
    expect(await orderState(order)).toBe('pending_payment');
  });

  it('repeat the same request to the provider until it is recorded', async () => {
    const order = await paidOrder();
    await refund('buyer', order);
    const send = vi.spyOn(provider, 'refund').mockRejectedValueOnce(new Error('provider down'));
    expect((await clean()).failures).toHaveLength(1);
    expect(await statusOf(order, order.payment)).toBe('refund_due');
    breakOnce(payments, 'markRefunded', 'before');
    expect((await clean()).failures).toHaveLength(1);
    expect(await statusOf(order, order.payment)).toBe('refund_due');
    expect(await clean()).toEqual({ ...nothing, refunded: 1 });
    const debts = send.mock.calls.map(([debt]) => debt);
    expect(debts).toHaveLength(3);
    expect(new Set(debts.map((debt) => JSON.stringify(debt))).size).toBe(1);
  });
});
