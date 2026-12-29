import { expect, it, vi } from 'vitest';
import type { OrderRepository } from '../domain/order.js';
import { ViewOrders } from './view-orders.js';

const list = vi.fn<OrderRepository['list']>().mockResolvedValue([]);
const find = vi.fn<OrderRepository['find']>().mockResolvedValue(undefined);
const orders = new ViewOrders({ list, find });
const { signal } = new AbortController();

it('refuses cursors that are not from the list', async () => {
  await expect(orders.list('buyer', 'x', signal)).rejects.toMatchObject({
    code: 'validation_failed',
    fields: { cursor: expect.any(String) },
  });
  expect(list).not.toHaveBeenCalled();
});

it('reports unknown orders without asking for impossible IDs', async () => {
  const missing = { kind: 'not_found', code: 'order_not_found' };
  await expect(orders.find('buyer', 'x', signal)).rejects.toMatchObject(missing);
  expect(find).not.toHaveBeenCalled();
  const id = '11111111-2222-4333-8444-abcdefabcdef';
  await expect(orders.find('buyer', id, signal)).rejects.toMatchObject(missing);
  expect(find).toHaveBeenCalledExactlyOnceWith('buyer', id, signal);
});
