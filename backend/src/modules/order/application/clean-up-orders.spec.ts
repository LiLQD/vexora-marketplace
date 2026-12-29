import { beforeEach, expect, it, vi } from 'vitest';
import type { Stock } from '../domain/checkout.js';
import type { OrderRepository, StaleOrders } from '../domain/order.js';
import { CleanUpOrders } from './clean-up-orders.js';

const orders = {
  findStale: vi.fn<OrderRepository['findStale']>(),
  cancel: vi.fn<OrderRepository['cancel']>(),
  moveTo: vi.fn<OrderRepository['moveTo']>(),
  deleteAbandoned: vi.fn<OrderRepository['deleteAbandoned']>(),
  markStockReleased: vi.fn<OrderRepository['markStockReleased']>(),
  markStockShipped: vi.fn<OrderRepository['markStockShipped']>(),
};
const release = vi.fn<Stock['release']>();
const ship = vi.fn<Stock['ship']>();
const cleanup = new CleanUpOrders(orders, { release, ship });
const nothing: StaleOrders = {
  overdue: [],
  unfinished: [],
  unreleased: [],
  unshipped: [],
  unconfirmed: [],
};
let stop: AbortController;
const run = (stale: Partial<StaleOrders>) => {
  orders.findStale.mockResolvedValue({ ...nothing, ...stale });
  return cleanup.run(stop.signal);
};
const idsOf = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.map(([id]) => id);

beforeEach(() => {
  vi.resetAllMocks();
  stop = new AbortController();
  orders.cancel.mockResolvedValue('cancelled');
  orders.moveTo.mockImplementation(async (_, to) => to);
  release.mockResolvedValue('released');
  ship.mockResolvedValue('shipped');
});

it('ends what is overdue, unfinished, or not released', async () => {
  const result = await run({ overdue: ['a'], unfinished: ['b'], unreleased: ['c'] });
  expect(result).toMatchObject({ expired: 1, removed: 1, released: 1, failures: [], more: false });
  expect(orders.cancel).toHaveBeenCalledExactlyOnceWith('a', 'expired', expect.any(AbortSignal));
  expect(orders.moveTo).toHaveBeenCalledExactlyOnceWith('b', 'abandoned', expect.any(AbortSignal));
  expect(idsOf(release)).toEqual(['a', 'b', 'c']);
  expect(idsOf(orders.deleteAbandoned)).toEqual(['b']);
  expect(idsOf(orders.markStockReleased)).toEqual(['a', 'c']);
});

it('leaves orders alone that were paid or finished meanwhile', async () => {
  orders.cancel.mockResolvedValue('confirmed');
  orders.moveTo.mockResolvedValueOnce('pending_payment').mockResolvedValueOnce(undefined);
  const result = await run({ overdue: ['a'], unfinished: ['b', 'c'] });
  expect(result).toMatchObject({ expired: 0, removed: 0, failures: [] });
  expect(release).not.toHaveBeenCalled();
});

it('finishes what was shipped, and completes what was delivered', async () => {
  const result = await run({ unshipped: ['a'], unconfirmed: ['b'] });
  expect(result).toMatchObject({ shipped: 1, completed: 1, failures: [] });
  expect(idsOf(ship)).toEqual(['a']);
  expect(idsOf(orders.markStockShipped)).toEqual(['a']);
  expect(orders.moveTo).toHaveBeenCalledExactlyOnceWith('b', 'completed', expect.any(AbortSignal));
  expect(release).not.toHaveBeenCalled();
});

it('never marks stock that it could not ship', async () => {
  ship.mockResolvedValue('not_reserved');
  const { shipped, failures } = await run({ unshipped: ['a'] });
  expect([shipped, failures.length]).toEqual([0, 1]);
  expect(orders.markStockShipped).not.toHaveBeenCalled();
});

it('goes on after an order that fails', async () => {
  const failure = new Error('x');
  release.mockRejectedValueOnce(failure);
  const overdue = Array.from({ length: 100 }, (_, i) => String(i));
  const result = await run({ overdue, unreleased: ['c'] });
  // The failed one would be found again at once, so the next batch waits.
  expect(result).toMatchObject({ expired: 99, released: 1, failures: [failure], more: false });
  await expect(run({ overdue })).resolves.toMatchObject({ expired: 100, more: true });
  expect(orders.findStale).toHaveBeenCalledWith(100, expect.any(AbortSignal));
});

it('stops between orders, which is not a failure', async () => {
  release.mockImplementationOnce(async () => {
    stop.abort();
    throw new Error('aborted');
  });
  const result = await run({ overdue: ['a', 'b'], unfinished: ['c'], unreleased: ['d'] });
  expect(result).toMatchObject({ expired: 0, removed: 0, released: 0, failures: [] });
  expect(release).toHaveBeenCalledOnce();
});
