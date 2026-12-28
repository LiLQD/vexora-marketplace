import { expect, it } from 'vitest';
import { vnd } from './vnd.js';

const MAX = Number.MAX_SAFE_INTEGER;

it.each([0, 1_000, MAX])('accepts %d', (amount) => {
  expect(vnd(amount)).toBe(amount);
});

it.each([
  ['a fraction', 0.5],
  ['a rounded fraction', 0.1 * 3 * 10],
  ['a negative amount', -1],
  ['not a number', Number.NaN],
  ['infinity', Infinity],
  ['a sum that was rounded', vnd(MAX) + vnd(2)],
  ['a product that was rounded', vnd(MAX) * 3],
])('refuses %s', (_name, amount) => {
  expect(() => vnd(amount)).toThrow(RangeError);
});
