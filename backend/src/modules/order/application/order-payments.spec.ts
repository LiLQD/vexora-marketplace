import { beforeEach, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { Order, OrderRepository } from '../domain/order.js';
import { OrderPayments } from './order-payments.js';
import type { ViewOrders } from './view-orders.js';

const moveTo = vi.fn<OrderRepository['moveTo']>();
const find = vi.fn<ViewOrders['find']>();
const payments = new OrderPayments({ moveTo }, { find });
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
  ['refunded', 'confirmed'],
  ['cancelled', 'cancelled'],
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
