import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../../shared/errors/app-error.js';
import type { Stock } from '../domain/checkout.js';
import type { Order, OrderRepository } from '../domain/order.js';
import { CancelOrder } from './cancel-order.js';
import type { ViewOrders } from './view-orders.js';

const cancel = vi.fn<OrderRepository['cancel']>();
const markStockReleased = vi.fn<OrderRepository['markStockReleased']>();
const find = vi.fn<ViewOrders['find']>();
const release = vi.fn<Stock['release']>();
const cancellation = new CancelOrder({ cancel, markStockReleased }, { find }, { release });
const { signal } = new AbortController();
const order = (status: string) => ({ id: 'order-1', status }) as Order;

beforeEach(() => {
  vi.resetAllMocks();
  find.mockResolvedValueOnce(order('pending_payment')).mockResolvedValue(order('cancelled'));
  cancel.mockResolvedValue('cancelled');
  release.mockResolvedValue('released');
});

it('cancels first, and then gives the stock back', async () => {
  await expect(cancellation.cancel('buyer', 'ORDER-1', signal)).resolves.toEqual(
    order('cancelled'),
  );
  expect(find).toHaveBeenCalledWith('buyer', 'ORDER-1', signal);
  expect(cancel).toHaveBeenCalledExactlyOnceWith('order-1', 'buyer', signal);
  const calls = [cancel, release, markStockReleased].map(
    ({ mock }) => mock.invocationCallOrder[0]!,
  );
  expect(calls).toEqual(calls.toSorted((a, b) => a - b));
});

it.each(['confirmed', 'shipping', 'refunded', undefined] as const)(
  'refuses an order that is %s',
  async (state) => {
    cancel.mockResolvedValue(state);
    const refused = { kind: 'conflict', code: 'order_not_cancellable' };
    await expect(cancellation.cancel('buyer', 'order-1', signal)).rejects.toMatchObject(refused);
    expect(release).not.toHaveBeenCalled();
  },
);

it('does not touch an order that the buyer cannot see', async () => {
  find.mockReset().mockRejectedValue(new AppError('not_found', 'order_not_found', 'x'));
  await expect(cancellation.cancel('buyer', 'order-1', signal)).rejects.toMatchObject({
    code: 'order_not_found',
  });
  expect(cancel).not.toHaveBeenCalled();
});

it('never marks stock that it could not release', async () => {
  release.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('already_shipped');
  await expect(cancellation.cancel('buyer', 'order-1', signal)).rejects.toThrow('down');
  await expect(cancellation.cancel('buyer', 'order-1', signal)).rejects.toThrow('was shipped');
  expect(markStockReleased).not.toHaveBeenCalled();
});
