import { expect, it, vi } from 'vitest';
import type { ReservationRepository } from '../domain/reservation.js';
import { StockReservations } from './stock-reservations.js';

const reserve = vi.fn<ReservationRepository['reserve']>().mockResolvedValue('reserved');
const stock = new StockReservations({ reserve, release: vi.fn(), ship: vi.fn() });
const { signal } = new AbortController();

it.each([
  ['no items', []],
  ['nothing of a product', [{ productId: 'a', quantity: 0 }]],
  ['a negative quantity', [{ productId: 'a', quantity: -1 }]],
  ['a fraction', [{ productId: 'a', quantity: 0.5 }]],
  [
    'a product twice',
    [
      { productId: 'a', quantity: 1 },
      { productId: 'a', quantity: 2 },
    ],
  ],
])('refuses to reserve %s', async (_name, items) => {
  await expect(stock.reserve('order', items, signal)).rejects.toThrow(RangeError);
  expect(reserve).not.toHaveBeenCalled();
});

it('reserves different products', async () => {
  const items = [
    { productId: 'a', quantity: 1 },
    { productId: 'b', quantity: 2 },
  ];
  await expect(stock.reserve('order', items, signal)).resolves.toBe('reserved');
  expect(reserve).toHaveBeenCalledExactlyOnceWith('order', items, signal);
});
