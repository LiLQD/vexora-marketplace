import { beforeEach, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { Order, OrderRepository } from '../domain/order.js';
import type { Stock } from '../domain/checkout.js';
import type { FulfilOrders } from './fulfil-orders.js';
import { OrderPayments } from './order-payments.js';
import type { ViewOrders } from './view-orders.js';

const moveTo = vi.fn<OrderRepository['moveTo']>();
const find = vi.fn<ViewOrders['find']>();
const refund = vi.fn<OrderRepository['refund']>();
const markStockReleased = vi.fn<OrderRepository['markStockReleased']>();
const findUncredited = vi.fn<OrderRepository['findUncredited']>();
const markCredited = vi.fn<OrderRepository['markCredited']>();
const findSold = vi.fn<FulfilOrders['find']>();
const release = vi.fn<Stock['release']>();
const payments = new OrderPayments(
  { moveTo, refund, markStockReleased, findUncredited, markCredited },
  { find },
  { find: findSold },
  { release },
);
const { signal } = new AbortController();
const inMs = (ms: number) => new Date(Date.now() + ms);

beforeEach(() => vi.resetAllMocks());

it.each([
  ['pending_payment', inMs(60_000), true],
  ['pending_payment', inMs(-1), false],
  ['confirmed', inMs(60_000), false],
  ['cancelled', inMs(60_000), false],
] as const)('says whether a %s order can be paid', async (status, expiresAt, isPayable) => {
  find.mockResolvedValue({ id: 'order-1', total: vnd(1000), status, expiresAt } as Order);
  const found = await payments.find('buyer', 'ORDER-1', signal);
  expect(found).toEqual({ id: 'order-1', total: 1000, isPayable });
  expect(find).toHaveBeenCalledExactlyOnceWith('buyer', 'ORDER-1', signal);
});

it.each([
  ['confirmed', 'confirmed'],
  ['completed', 'confirmed'],
  ['refunded', 'closed'],
  ['cancelled', 'closed'],
] as const)('confirms an order that is then %s', async (state, outcome) => {
  moveTo.mockResolvedValue(state);
  await expect(payments.confirm('order-1', signal)).resolves.toBe(outcome);
  expect(moveTo).toHaveBeenCalledExactlyOnceWith('order-1', 'confirmed', signal);
});

it.each(['placing', 'abandoned', undefined] as const)(
  'never confirms an order that is %s',
  async (state) => {
    moveTo.mockResolvedValue(state);
    await expect(payments.confirm('order-1', signal)).rejects.toThrow('only a placed order');
  },
);

it('refunds first, and then gives the stock back', async () => {
  refund.mockResolvedValue('refunded');
  release.mockResolvedValue('released');
  await expect(payments.refund('order-1', 'seller', signal)).resolves.toBe('refunded');
  expect(refund).toHaveBeenCalledExactlyOnceWith('order-1', 'seller', signal);
  const calls = [refund, release, markStockReleased].map(
    ({ mock }) => mock.invocationCallOrder[0]!,
  );
  expect(calls).toEqual(calls.toSorted((a, b) => a - b));
});

it.each(['packing', 'shipping', 'cancelled', undefined] as const)(
  'keeps the stock when the order stays %s',
  async (state) => {
    refund.mockResolvedValue(state);
    await expect(payments.refund('order-1', 'buyer', signal)).resolves.toBe('refused');
    expect(release).not.toHaveBeenCalled();
  },
);
