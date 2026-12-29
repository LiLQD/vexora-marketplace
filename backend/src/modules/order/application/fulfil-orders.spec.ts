import { beforeEach, expect, it, vi } from 'vitest';
import type { Sellers, Stock } from '../domain/checkout.js';
import type { Order, OrderRepository } from '../domain/order.js';
import { FulfilOrders } from './fulfil-orders.js';

const ID = '11111111-2222-4333-8444-abcdefabcdef';
const orders = {
  listForShop: vi.fn<OrderRepository['listForShop']>(),
  findForShop: vi.fn<OrderRepository['findForShop']>(),
  moveTo: vi.fn<OrderRepository['moveTo']>(),
  markStockShipped: vi.fn<OrderRepository['markStockShipped']>(),
};
const ship = vi.fn<Stock['ship']>();
const find = vi.fn<Sellers['find']>();
const fulfilment = new FulfilOrders(orders, { ship }, { find });
const { signal } = new AbortController();
const missing = { kind: 'not_found', code: 'order_not_found' };

beforeEach(() => {
  vi.resetAllMocks();
  find.mockResolvedValue({ shopId: 'shop-1' });
  orders.listForShop.mockResolvedValue([]);
  orders.findForShop.mockResolvedValue({ id: ID } as Order);
  orders.moveTo.mockImplementation(async (_, to) => to);
  ship.mockResolvedValue('shipped');
});

it.each([
  [{ status: 'pending_payment', cursor: undefined }, ['status']],
  [{ status: '', cursor: undefined }, ['status']],
  [{ status: 'packing', cursor: 'x' }, ['cursor']],
  [{ status: 'x', cursor: '' }, ['status', 'cursor']],
])('refuses the list options %j', async (input, fields) => {
  const error = await fulfilment.list('seller', input, signal).catch((thrown) => thrown);
  expect(error).toMatchObject({ code: 'validation_failed' });
  expect(Object.keys(error.fields)).toEqual(fields);
  expect(orders.listForShop).not.toHaveBeenCalled();
});

it('shows nothing to someone without a shop', async () => {
  find.mockResolvedValue(undefined);
  const input = { status: 'confirmed', cursor: undefined };
  const empty = { items: [], nextCursor: null };
  await expect(fulfilment.list('buyer', input, signal)).resolves.toEqual(empty);
  await expect(fulfilment.find('buyer', ID, signal)).rejects.toMatchObject(missing);
  await expect(fulfilment.setStatus('buyer', ID, 'packing', signal)).rejects.toMatchObject(missing);
  expect(orders.moveTo).not.toHaveBeenCalled();
});

it('changes only orders of the own shop', async () => {
  await expect(fulfilment.find('seller', 'x', signal)).rejects.toMatchObject(missing);
  expect(orders.findForShop).not.toHaveBeenCalled();
  orders.findForShop.mockResolvedValue(undefined);
  await expect(fulfilment.setStatus('seller', ID, 'packing', signal)).rejects.toMatchObject(
    missing,
  );
  expect(orders.findForShop).toHaveBeenCalledWith('shop-1', ID, signal);
  expect(orders.moveTo).not.toHaveBeenCalled();
});

it.each(['packing', 'delivered'])('leaves the stock alone for %s', async (status) => {
  await fulfilment.setStatus('seller', ID, status, signal);
  expect(orders.moveTo).toHaveBeenCalledExactlyOnceWith(ID, status, signal);
  expect(ship).not.toHaveBeenCalled();
});

it('ships first, and then changes the stock', async () => {
  await fulfilment.setStatus('seller', ID, 'shipping', signal);
  const calls = [orders.moveTo, ship, orders.markStockShipped].map(
    ({ mock }) => mock.invocationCallOrder[0]!,
  );
  expect(calls).toEqual(calls.toSorted((a, b) => a - b));
});

it('never ships an order that was refunded meanwhile', async () => {
  orders.moveTo.mockResolvedValue('refunded');
  await expect(fulfilment.setStatus('seller', ID, 'shipping', signal)).rejects.toMatchObject({
    kind: 'conflict',
    code: 'order_status_conflict',
  });
  expect(ship).not.toHaveBeenCalled();
});

it.each(['completed', 'refunded', 'confirmed', 'cancelled', ''])(
  'does not let sellers set %j',
  async (status) => {
    await expect(fulfilment.setStatus('seller', ID, status, signal)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { status: expect.any(String) },
    });
    expect(orders.moveTo).not.toHaveBeenCalled();
  },
);
