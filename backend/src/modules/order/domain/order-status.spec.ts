import { describe, expect, it } from 'vitest';
import { canMove, canRefund, isPlaced, ORDER_STATUSES, type OrderState } from './order-status.js';

const STATES: OrderState[] = ['placing', 'abandoned', ...ORDER_STATUSES];
const ALLOWED = new Set([
  'placing pending_payment',
  'placing abandoned',
  'pending_payment confirmed',
  'pending_payment cancelled',
  'confirmed packing',
  'confirmed refunded',
  'packing shipping',
  'packing refunded',
  'shipping delivered',
  'delivered completed',
]);

describe('order states', () => {
  const pairs = STATES.flatMap((from) => STATES.map((to) => ({ from, to })));
  it.each(pairs)('$from -> $to', ({ from, to }) => {
    expect(canMove(from, to)).toBe(ALLOWED.has(`${from} ${to}`));
  });

  it('allow refunds for sellers longer than for buyers', () => {
    expect(STATES.filter((state) => canRefund(state, 'buyer'))).toEqual(['confirmed']);
    expect(STATES.filter((state) => canRefund(state, 'seller'))).toEqual(['confirmed', 'packing']);
  });

  it('hide unfinished orders', () => {
    expect(STATES.filter((state) => !isPlaced(state))).toEqual(['placing', 'abandoned']);
  });
});
