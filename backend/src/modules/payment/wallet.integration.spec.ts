import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { OrderPayments } from '../order/index.js';
import { CleanUpWallets } from './application/clean-up-wallets.js';
import { ViewWallet } from './application/view-wallet.js';
import { WithdrawMoney } from './application/withdraw-money.js';
import { WalletCleanupTimer } from './delivery/schedule/wallet-cleanup.timer.js';
import { PostgresWalletRepository } from './infrastructure/postgres/postgres-wallet.repository.js';
import {
  SimulatedProvider,
  UNKNOWN_ACCOUNT,
} from './infrastructure/provider/simulated-provider.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let withdrawals: WithdrawMoney;
let views: ViewWallet;
let cleanup: CleanUpWallets;
let wallets: PostgresWalletRepository;
let orders: OrderPayments;
let bank: SimulatedProvider;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(url);
  const logger = createLogger('info', { write: () => undefined });
  const secret = 'a secret of at least 32 characters';
  const config = loadConfig({ DATABASE_URL: url, PAYMENT_WEBHOOK_SECRET: secret });
  app = await createApp(AppModule.forRoot(config, logger), logger);
  await app.init();
  withdrawals = app.get(WithdrawMoney, { strict: false });
  views = app.get(ViewWallet, { strict: false });
  cleanup = app.get(CleanUpWallets, { strict: false });
  wallets = app.get(PostgresWalletRepository, { strict: false });
  orders = app.get(OrderPayments, { strict: false });
  bank = app.get(SimulatedProvider, { strict: false });
  // The tests decide when the cleanup runs.
  await app.get(WalletCleanupTimer, { strict: false }).onModuleDestroy();
}, 90_000);
beforeEach(async () => {
  await clean();
});
/** Whatever a test did, every balance must be the sum of its entries. */
afterEach(async () => {
  vi.restoreAllMocks();
  const { rows } = await admin.query(
    `SELECT w.shop_id FROM payments.wallets w LEFT JOIN payments.wallet_entries e USING (shop_id)
     GROUP BY w.shop_id, w.balance
     HAVING w.balance <> coalesce(sum(CASE
       WHEN e.kind IN ('sale', 'withdrawal_returned') THEN e.amount ELSE -e.amount END), 0)`,
  );
  expect(rows).toEqual([]);
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(10_000);
const many = <T>(times: number, work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => work(i)));
const outcomeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error) => error.code ?? error.message,
  );
const nothing = { credited: 0, unpaid: 0, withdrawn: 0, failures: [], more: false };
const clean = () => cleanup.run(new AbortController().signal);

type Seller = { id: string; shopId: string };
async function newSeller(): Promise<Seller> {
  const id = randomUUID();
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO vendor.shops
       (owner_id, name, slug, description, status, submitted_at, approved_at, created_at, updated_at)
     VALUES ($1, 'Shop', $2, 'x', 'approved', now(), now(), now(), now()) RETURNING id`,
    [id, `s-${id}`],
  );
  return { id, shopId: rows[0]!.id };
}
/** An order and its payment. Items do not matter here. */
async function sell(
  { shopId }: Seller,
  { total = 100_000, status = 'completed', payment = 'paid' as string | null } = {},
): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO orders.orders
       (buyer_id, idempotency_key, status, shop_id, shop_name, shop_slug, recipient_name,
        recipient_phone, recipient_address, total, created_at, updated_at, completes_at)
     VALUES (gen_random_uuid(), 'x', $1, $2, 'x', 'x', 'x', 'x', 'x', $3, now(), now(), now() + '7 days')
     RETURNING id`,
    [status, shopId, total],
  );
  const { id } = rows[0]!;
  if (payment) {
    await admin.query(
      `INSERT INTO payments.payments (order_id, buyer_id, idempotency_key, amount, status,
         transaction_id, received_amount, created_at, updated_at)
       VALUES ($1, gen_random_uuid(), 'x', $2, $3, gen_random_uuid(), $2, now(), now())`,
      [id, total, payment],
    );
  }
  return id;
}
const account = { bankName: 'ACB', accountNumber: '0123456789', accountName: 'AN' };
const withdraw = ({ id }: Seller, changes = {}) => {
  const input = { key: randomUUID(), amount: 60_000, ...account, ...changes };
  return withdrawals.withdraw(id, input, soon());
};
const balance = ({ id }: Seller) => views.balance(id, soon());
const entries = async ({ id }: Seller) =>
  (await views.listEntries(id, undefined, soon())).items.map(({ kind, amount }) => [kind, amount]);
const statusOf = async ({ id }: Seller, withdrawal: string) =>
  (await views.findWithdrawal(id, withdrawal, soon())).status;

/** Makes the next call fail, with or without its effect, like a crash or a lost answer. */
function breakOnce(target: object, method: string, when: 'before' | 'after') {
  const methods = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = methods[method]!.bind(target);
  vi.spyOn(methods, method).mockImplementationOnce(async (...args) => {
    if (when === 'after') await real(...args);
    throw new Error('crash');
  });
}

it('pays the seller once for each completed order, less the commission', async () => {
  const [seller, other] = [await newSeller(), await newSeller()];
  await many(3, () => sell(seller));
  await sell(other, { total: 19 });
  for (const status of ['confirmed', 'packing', 'shipping', 'delivered']) {
    await sell(seller, { status });
  }
  expect(await balance(seller)).toBe(0);
  const runs = await many(5, clean);
  expect(runs.flatMap(({ failures }) => failures)).toEqual([]);
  expect([await balance(seller), await balance(other)]).toEqual([285_000, 19]);
  const paid = await entries(seller);
  expect(paid).toHaveLength(6);
  expect(paid.filter(([kind]) => kind === 'commission')).toEqual(
    Array.from({ length: 3 }, () => ['commission', 5_000]),
  );
  // Too little for a commission.
  expect(await entries(other)).toEqual([['sale', 19]]);
  expect(await clean()).toEqual(nothing);
});

it('credits the same order from many processes at once without an error', async () => {
  const seller = await newSeller();
  await sell(seller);
  await clean();
  const id = await sell(seller);
  const outcomes = await many(10, () => wallets.credit({ id, shopId: seller.shopId }, soon()));
  expect(new Set(outcomes)).toEqual(new Set(['credited']));
  expect(await balance(seller)).toBe(190_000);
});

it('waits for a payment that is not settled yet, and reports a missing one', async () => {
  const seller = await newSeller();
  const order = await sell(seller, { payment: 'received' });
  await sell(seller, { payment: null });
  await sell(seller, { payment: 'refund_due' });
  expect(await clean()).toEqual({ ...nothing, unpaid: 2 });
  expect(await balance(seller)).toBe(0);
  await admin.query(`UPDATE payments.payments SET status = 'paid' WHERE order_id = $1`, [order]);
  expect(await clean()).toEqual({ ...nothing, credited: 1 });
  expect(await balance(seller)).toBe(95_000);
});

it.each([
  ['credit', 'before'],
  ['credit', 'after'],
  ['markCredited', 'before'],
  ['markCredited', 'after'],
] as const)('pays once after a crash %s, %s its effect', async (method, when) => {
  const seller = await newSeller();
  await sell(seller);
  breakOnce(method === 'credit' ? wallets : orders, method, when);
  expect((await clean()).failures).toHaveLength(1);
  await clean();
  expect(await balance(seller)).toBe(95_000);
  expect(await clean()).toEqual(nothing);
});

it('never pays out more than the balance, however many ask at once', async () => {
  const seller = await newSeller();
  await many(2, () => sell(seller));
  await clean();
  const outcomes = await many(12, () => outcomeOf(withdraw(seller)));
  expect(outcomes.filter((outcome) => outcome === 'ok')).toHaveLength(3);
  expect(new Set(outcomes)).toEqual(new Set(['ok', 'balance_too_low']));
  expect(await balance(seller)).toBe(10_000);
  const poor = await newSeller();
  expect(await outcomeOf(withdraw(poor))).toBe('balance_too_low');
});

it('can withdraw everything, but only once for each key', async () => {
  const [seller, other] = [await newSeller(), await newSeller()];
  await many(2, () => sell(seller));
  await sell(other);
  await clean();
  const key = randomUUID();
  const same = await many(10, () => withdraw(seller, { key, amount: 95_000 }));
  expect(new Set(same.map(({ id }) => id)).size).toBe(1);
  expect(same[0]).toMatchObject({ amount: 95_000, account, status: 'pending' });
  expect(await balance(seller)).toBe(95_000);
  expect(await outcomeOf(withdraw(seller, { key }))).toBe('idempotency_key_reused');
  // Another shop can use the same key, and sees nothing of the first one.
  const { id } = await withdraw(other, { key });
  expect(id).not.toBe(same[0]!.id);
  expect(await outcomeOf(statusOf(seller, id))).toBe('withdrawal_not_found');
  await withdraw(seller, { amount: 95_000 });
  expect(await balance(seller)).toBe(0);
});

it('sends withdrawals to the bank, and takes back rejected money once', async () => {
  const seller = await newSeller();
  await many(2, () => sell(seller));
  await clean();
  const paid = await withdraw(seller);
  const rejected = await withdraw(seller, { accountNumber: UNKNOWN_ACCOUNT });
  expect(await balance(seller)).toBe(70_000);
  await many(5, clean);
  expect(await statusOf(seller, paid.id)).toBe('paid');
  expect(await statusOf(seller, rejected.id)).toBe('rejected');
  // Late answers change nothing.
  await wallets.finish(paid.id, 'rejected', soon());
  await wallets.finish(rejected.id, 'rejected', soon());
  expect(await statusOf(seller, paid.id)).toBe('paid');
  expect(await balance(seller)).toBe(130_000);
  expect((await entries(seller)).slice(0, 3)).toEqual([
    ['withdrawal_returned', 60_000],
    ['withdrawal', 60_000],
    ['withdrawal', 60_000],
  ]);
});

it.each([
  ['payOut', 'before'],
  ['payOut', 'after'],
  ['finish', 'before'],
  ['finish', 'after'],
] as const)('repeats the same payout after a crash of %s, %s its effect', async (method, when) => {
  const seller = await newSeller();
  await sell(seller);
  await clean();
  const { id } = await withdraw(seller, { accountNumber: UNKNOWN_ACCOUNT });
  const send = vi.spyOn(bank, 'payOut');
  breakOnce(method === 'payOut' ? bank : wallets, method, when);
  expect((await clean()).failures).toHaveLength(1);
  await clean();
  expect(await statusOf(seller, id)).toBe('rejected');
  expect(await balance(seller)).toBe(95_000);
  expect(new Set(send.mock.calls.map(([payout]) => payout.id))).toEqual(new Set([id]));
  expect(await clean()).toEqual(nothing);
});

it('pays a suspended shop, which can only withdraw once it is restored', async () => {
  const seller = await newSeller();
  const setStatus = (status: string, reason: string | null) =>
    admin.query('UPDATE vendor.shops SET status = $2, suspension_reason = $3 WHERE id = $1', [
      seller.shopId,
      status,
      reason,
    ]);
  await sell(seller);
  await setStatus('suspended', 'x');
  await clean();
  expect(await balance(seller)).toBe(95_000);
  expect(await outcomeOf(withdraw(seller))).toBe('shop_not_approved');
  await setStatus('approved', null);
  expect(await outcomeOf(withdraw(seller))).toBe('ok');
});

it('lists every entry once, the newest first', async () => {
  const seller = await newSeller();
  await many(23, () => sell(seller));
  await clean();
  const all = [];
  let cursor: string | null | undefined;
  while (cursor !== null) {
    const page = await views.listEntries(seller.id, cursor, soon());
    all.push(...page.items);
    cursor = page.nextCursor;
  }
  expect(new Set(all.map(({ id }) => id)).size).toBe(46);
  const times = all.map(({ createdAt }) => createdAt.getTime());
  expect(times).toEqual(times.toSorted((a, b) => b - a));
});

it('refuses a balance below zero in the database too', async () => {
  const { shopId } = await newSeller();
  const values = `VALUES ('${shopId}', -1, now())`;
  await expect(admin.query(`INSERT INTO payments.wallets ${values}`)).rejects.toThrow(
    'payments_wallets_balance_covered',
  );
});
