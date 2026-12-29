import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { CartItem, CartRepository, Offer, Offers } from '../domain/cart.js';
import { ManageCart } from './manage-cart.js';

const USER = '11111111-2222-4333-8444-abcdefabcdef';
const [A, B, C] = ['a', 'b', 'c'].map((x) => `${x.repeat(8)}-5d0f-4c57-9b1c-0a7d6a1f2b3c`) as [
  string,
  string,
  string,
];
const [one, two] = ['one', 'two'].map((id) => ({ id, name: `Shop ${id}`, slug: id })) as [
  Offer['shop'],
  Offer['shop'],
];
const offer = (changes: Partial<Offer> = {}): Offer => ({
  name: 'Túi vải',
  price: vnd(150_000),
  available: 10,
  shop: one,
  ...changes,
});
const item = (productId: string, quantity = 1): CartItem => ({
  productId,
  name: 'Old name',
  quantity,
});

const list = vi.fn<CartRepository['list']>();
const set = vi.fn<CartRepository['set']>();
const remove = vi.fn<CartRepository['remove']>();
const clear = vi.fn<CartRepository['clear']>();
const findMany = vi.fn<Offers['findMany']>();
const cart = new ManageCart({ list, set, remove, clear, removeOrdered: vi.fn() }, { findMany });
const { signal } = new AbortController();

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
  set.mockReset().mockResolvedValue('saved');
  remove.mockReset().mockResolvedValue();
  clear.mockReset().mockResolvedValue();
  findMany.mockReset().mockResolvedValue(new Map([[A, offer()]]));
});

describe('viewing', () => {
  it('groups by shop with current names and prices, in the order of adding', async () => {
    list.mockResolvedValue([item(B, 2), item(A, 3), item(C, 1)]);
    findMany.mockResolvedValue(
      new Map([
        [A, offer()],
        [B, offer({ name: 'Mũ', price: vnd(99_999), shop: two })],
        [C, offer({ price: vnd(1_000), shop: two })],
      ]),
    );
    const line = { name: 'Túi vải', status: 'available' };
    await expect(cart.view(USER, signal)).resolves.toEqual({
      shops: [
        {
          shop: two,
          items: [
            { ...line, name: 'Mũ', productId: B, quantity: 2, price: 99_999, lineTotal: 199_998 },
            { ...line, productId: C, quantity: 1, price: 1_000, lineTotal: 1_000 },
          ],
          subtotal: 200_998,
        },
        {
          shop: one,
          items: [{ ...line, productId: A, quantity: 3, price: 150_000, lineTotal: 450_000 }],
          subtotal: 450_000,
        },
      ],
      unavailable: [],
      total: 650_998,
    });
    expect(findMany).toHaveBeenCalledExactlyOnceWith([B, A, C], signal);
  });

  it('counts only what can be bought', async () => {
    list.mockResolvedValue([item(A, 10), item(B, 11), item(C, 5)]);
    findMany.mockResolvedValue(
      new Map([
        [A, offer()],
        [B, offer()],
      ]),
    );
    const viewed = await cart.view(USER, signal);
    expect(viewed.shops[0]!.items.map(({ status }) => status)).toEqual([
      'available',
      'not_enough_stock',
    ]);
    expect(viewed.unavailable).toEqual([item(C, 5)]);
    expect(viewed.shops[0]!.subtotal).toBe(1_500_000);
    expect(viewed.total).toBe(1_500_000);
  });

  it('keeps the largest possible cart exact', async () => {
    const ids = Array.from({ length: 100 }, (_, i) => String(i));
    list.mockResolvedValue(ids.map((id) => item(id, 99)));
    const most = offer({ price: vnd(1_000_000_000), available: 1_000_000 });
    findMany.mockResolvedValue(new Map(ids.map((id) => [id, most])));
    expect((await cart.view(USER, signal)).total).toBe(9_900_000_000_000);
  });

  it('is empty at first, and fails when catalog cannot answer', async () => {
    findMany.mockResolvedValue(new Map());
    const empty = { shops: [], unavailable: [], total: 0 };
    await expect(cart.view(USER, signal)).resolves.toEqual(empty);
    findMany.mockRejectedValue(new Error('down'));
    await expect(cart.view(USER, signal)).rejects.toThrow('down');
  });
});

describe('setting a quantity', () => {
  it('saves the final quantity and current name, and returns the cart', async () => {
    list.mockResolvedValue([item(A, 10)]);
    const viewed = await cart.setItem(USER, A.toUpperCase(), 10, signal);
    const saved = { productId: A, name: 'Túi vải', quantity: 10 };
    expect(set).toHaveBeenCalledExactlyOnceWith(USER, saved, signal);
    expect(viewed.total).toBe(1_500_000);
  });

  it.each([undefined, 0, -1, 100, 1.5])('refuses the quantity %s', async (quantity) => {
    await expect(cart.setItem(USER, A, quantity, signal)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { quantity: expect.any(String) },
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('refuses products that are not public, too few, or too many', async () => {
    const missing = { kind: 'not_found', code: 'product_not_found' };
    await expect(cart.setItem(USER, 'x', 1, signal)).rejects.toMatchObject(missing);
    expect(findMany).not.toHaveBeenCalled();
    await expect(cart.setItem(USER, B, 1, signal)).rejects.toMatchObject(missing);
    const short = { kind: 'conflict', code: 'not_enough_stock' };
    await expect(cart.setItem(USER, A, 11, signal)).rejects.toMatchObject(short);
    expect(set).not.toHaveBeenCalled();
    set.mockResolvedValue('cart_full');
    const full = { kind: 'conflict', code: 'cart_full' };
    await expect(cart.setItem(USER, A, 1, signal)).rejects.toMatchObject(full);
  });
});

it('removes products and clears the cart without asking catalog', async () => {
  await cart.removeItem(USER, A, signal);
  await cart.removeItem(USER, 'x', signal);
  expect(remove).toHaveBeenCalledExactlyOnceWith(USER, A, signal);
  await cart.clear(USER, signal);
  expect(clear).toHaveBeenCalledExactlyOnceWith(USER, signal);
  expect(findMany).not.toHaveBeenCalled();
});
