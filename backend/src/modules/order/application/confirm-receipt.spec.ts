import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../../shared/errors/app-error.js';
import type { Order, OrderRepository } from '../domain/order.js';
import type { OrderState } from '../domain/order-status.js';
import { canMove } from '../domain/order-status.js';
import { ConfirmReceipt } from './confirm-receipt.js';
import type { ViewOrders } from './view-orders.js';

const moveTo = vi.fn<OrderRepository['moveTo']>();
const find = vi.fn<ViewOrders['find']>();
const receipt = new ConfirmReceipt({ moveTo }, { find });
const { signal } = new AbortController();
let state: OrderState | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  find.mockImplementation(async () => ({ id: 'order-1', status: state }) as Order);
  moveTo.mockImplementation(async (_, to) => {
    if (state && canMove(state, to)) state = to;
    return state;
  });
});

it.each(['shipping', 'delivered', 'completed'] as const)(
  'completes an order that is %s',
  async (from) => {
    state = from;
    const order = await receipt.confirm('buyer', 'ORDER-1', signal);
    expect(order.status).toBe('completed');
    expect(find).toHaveBeenCalledWith('buyer', 'ORDER-1', signal);
  },
);

it.each(['pending_payment', 'confirmed', 'packing', 'cancelled', 'refunded'] as const)(
  'refuses an order that is %s',
  async (from) => {
    state = from;
    const refused = { kind: 'conflict', code: 'order_not_shipped' };
    await expect(receipt.confirm('buyer', 'order-1', signal)).rejects.toMatchObject(refused);
    expect(state).toBe(from);
  },
);

it('does not touch an order that the buyer cannot see', async () => {
  find.mockRejectedValue(new AppError('not_found', 'order_not_found', 'x'));
  await expect(receipt.confirm('buyer', 'order-1', signal)).rejects.toMatchObject({
    code: 'order_not_found',
  });
  expect(moveTo).not.toHaveBeenCalled();
});
