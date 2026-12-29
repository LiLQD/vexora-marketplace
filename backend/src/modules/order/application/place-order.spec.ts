import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { Basket, Baskets, Sellers, Shops, Stock } from '../domain/checkout.js';
import type { Order, OrderRepository, SavedOrder } from '../domain/order.js';
import { PlaceOrder } from './place-order.js';

const BUYER = 'buyer';
const KEY = 'a-key-of-16-chars';
const shop = { id: 'shop-1', name: 'Shop', slug: 'shop' };
const recipient = { name: 'Nguyễn An', phone: '0912345678', address: '1 Lê Lợi\nHuế' };
const items = [
  { productId: 'b', name: 'Mũ', price: vnd(99_999), quantity: 3 },
  { productId: 'a', name: 'Túi', price: vnd(150_000), quantity: 1 },
];
const quantities = [
  { productId: 'b', quantity: 3 },
  { productId: 'a', quantity: 1 },
];
const TOTAL = vnd(449_997);
const input = {
  key: KEY,
  shop: 'shop',
  recipientName: recipient.name,
  phone: recipient.phone,
  address: recipient.address,
  expectedTotal: TOTAL as number,
};
const createdAt = new Date('2026-01-01T00:00:00Z');
const saved = (changes: Partial<SavedOrder> = {}): SavedOrder => ({
  id: 'order-1',
  status: 'placing',
  shop,
  items,
  total: TOTAL,
  recipient,
  createdAt,
  expiresAt: null,
  cancelReason: null,
  ...changes,
});
const placed = { ...saved(), status: 'pending_payment', expiresAt: createdAt } as Order;
const basket = (): Basket => ({
  shop,
  items: items.map((item) => ({ ...item, status: 'available' })),
});

const orders = {
  findByKey: vi.fn<OrderRepository['findByKey']>(),
  create: vi.fn<OrderRepository['create']>(),
  moveTo: vi.fn<OrderRepository['moveTo']>(),
  cancel: vi.fn<OrderRepository['cancel']>(),
  markStockReleased: vi.fn<OrderRepository['markStockReleased']>(),
  findStale: vi.fn<OrderRepository['findStale']>(),
  deleteAbandoned: vi.fn<OrderRepository['deleteAbandoned']>(),
  list: vi.fn<OrderRepository['list']>(),
  find: vi.fn<OrderRepository['find']>(),
};
const baskets = {
  find: vi.fn<Baskets['find']>(),
  removeOrdered: vi.fn<Baskets['removeOrdered']>(),
};
const stock = { reserve: vi.fn<Stock['reserve']>(), release: vi.fn<Stock['release']>() };
const shops = { findMany: vi.fn<Shops['findMany']>() };
const sellers = { find: vi.fn<Sellers['find']>() };
const checkout = new PlaceOrder(orders, baskets, stock, shops, sellers);
const { signal } = new AbortController();
const place = (changes: Partial<typeof input> = {}) =>
  checkout.place(BUYER, { ...input, ...changes }, signal);

beforeEach(() => {
  vi.resetAllMocks();
  orders.create.mockResolvedValue(saved());
  orders.moveTo.mockImplementation(async (_, to) => to);
  orders.find.mockResolvedValue(placed);
  baskets.find.mockResolvedValue(basket());
  stock.reserve.mockResolvedValue('reserved');
  shops.findMany.mockResolvedValue(new Map([[shop.id, shop]]));
});

describe('placing an order', () => {
  it('saves copies, holds the stock, and then empties that part of the cart', async () => {
    await expect(place()).resolves.toBe(placed);
    expect(orders.find).toHaveBeenCalledExactlyOnceWith(BUYER, 'order-1', signal);
    const draft = { shop, items, total: TOTAL, recipient };
    expect(orders.create).toHaveBeenCalledExactlyOnceWith(BUYER, KEY, draft, signal);
    expect(stock.reserve).toHaveBeenCalledExactlyOnceWith('order-1', quantities, signal);
    expect(orders.moveTo).toHaveBeenCalledExactlyOnceWith('order-1', 'pending_payment', signal);
    expect(baskets.removeOrdered).toHaveBeenCalledExactlyOnceWith(BUYER, items, createdAt, signal);
    const steps = [orders.create, stock.reserve, orders.moveTo, baskets.removeOrdered];
    const calls = steps.map(({ mock }) => mock.invocationCallOrder[0]!);
    expect(calls).toEqual(calls.toSorted((a, b) => a - b));
    expect(stock.release).not.toHaveBeenCalled();
  });

  it.each(['0912 345 678', '+84912345678', '+84 912.345-678'])(
    'reads the phone number %s',
    async (phone) => {
      await place({ phone, recipientName: '  Nguyễn An ', address: '1 Lê Lợi\r\nHuế\n' });
      expect(orders.create.mock.calls[0]![2].recipient).toEqual(recipient);
    },
  );

  it.each([
    ['idempotency_key', { key: 'too-short' }],
    ['idempotency_key', { key: 'x'.repeat(65) }],
    ['idempotency_key', { key: 'two-keys-in-one, two-keys-in-one' }],
    ['shop', { shop: 'No Slug' }],
    ['recipient_name', { recipientName: '  ' }],
    ['recipient_name', { recipientName: 'x'.repeat(101) }],
    ['recipient_name', { recipientName: 'a\nb' }],
    ['phone', { phone: '' }],
    ['phone', { phone: '12345' }],
    ['phone', { phone: '0912345678x' }],
    ['address', { address: '' }],
    ['address', { address: 'x'.repeat(301) }],
    ['expected_total', { expectedTotal: 0 }],
    ['expected_total', { expectedTotal: -1 }],
  ])('refuses an invalid %s: %o', async (field, changes) => {
    await expect(place(changes)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(orders.findByKey).not.toHaveBeenCalled();
  });

  it('names every missing field at once', async () => {
    const failure = await checkout.place(BUYER, {}, signal).catch((error) => error);
    expect(Object.keys(failure.fields)).toHaveLength(6);
  });

  it('saves nothing when the cart does not allow the order', async () => {
    baskets.find.mockResolvedValueOnce(undefined);
    await expect(place()).rejects.toMatchObject({ code: 'nothing_to_order' });
    sellers.find.mockResolvedValueOnce({ shopId: shop.id });
    await expect(place()).rejects.toMatchObject({ code: 'own_shop' });
    const short = basket();
    short.items[1]!.status = 'not_enough_stock';
    baskets.find.mockResolvedValueOnce(short);
    await expect(place()).rejects.toMatchObject({ code: 'not_enough_stock' });
    for (const expectedTotal of [TOTAL - 1, TOTAL + 1]) {
      await expect(place({ expectedTotal })).rejects.toMatchObject({ code: 'total_changed' });
    }
    expect(orders.create).not.toHaveBeenCalled();
    sellers.find.mockResolvedValueOnce({ shopId: 'another shop' });
    await expect(place()).resolves.toMatchObject({ status: 'pending_payment' });
  });
});

describe('sending a request again', () => {
  it('returns the order as it is now, and only repeats the cart', async () => {
    orders.findByKey.mockResolvedValue(saved({ status: 'shipping' }));
    orders.find.mockResolvedValue({ ...placed, status: 'shipping' });
    await expect(place()).resolves.toMatchObject({ id: 'order-1', status: 'shipping' });
    expect(baskets.find).not.toHaveBeenCalled();
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(baskets.removeOrdered).toHaveBeenCalledExactlyOnceWith(BUYER, items, createdAt, signal);
  });

  it('continues an unfinished order without reading the cart', async () => {
    orders.findByKey.mockResolvedValue(saved());
    await expect(place()).resolves.toMatchObject({ status: 'pending_payment' });
    expect(baskets.find).not.toHaveBeenCalled();
    expect(orders.create).not.toHaveBeenCalled();
    expect(stock.reserve).toHaveBeenCalledOnce();
  });

  it.each([
    { shop: 'other-shop' },
    { recipientName: 'Other' },
    { phone: '0987654321' },
    { address: 'Other' },
    { expectedTotal: 1 },
  ])('refuses the key for other details: %o', async (changes) => {
    const reused = { kind: 'conflict', code: 'idempotency_key_reused' };
    for (const status of ['placing', 'pending_payment'] as const) {
      orders.findByKey.mockResolvedValue(saved({ status }));
      await expect(place(changes)).rejects.toMatchObject(reused);
    }
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(baskets.removeOrdered).not.toHaveBeenCalled();
  });

  it('refuses other details that another request saved at the same time', async () => {
    orders.create.mockResolvedValue(saved({ recipient: { ...recipient, address: 'Other' } }));
    await expect(place()).rejects.toMatchObject({ code: 'idempotency_key_reused' });
    expect(stock.reserve).not.toHaveBeenCalled();
  });

  it('starts over after an abandoned order, once that is cleaned up', async () => {
    orders.findByKey.mockResolvedValue(saved({ id: 'old', status: 'abandoned' }));
    await expect(place()).resolves.toMatchObject({ id: 'order-1' });
    expect(stock.release).toHaveBeenCalledExactlyOnceWith('old', signal);
    expect(orders.deleteAbandoned).toHaveBeenCalledExactlyOnceWith('old', signal);
  });
});

describe('an order that cannot hold its stock', () => {
  const expectDiscarded = () => {
    expect(orders.moveTo).toHaveBeenLastCalledWith('order-1', 'abandoned', signal);
    expect(stock.release).toHaveBeenCalledExactlyOnceWith('order-1', signal);
    expect(orders.deleteAbandoned).toHaveBeenCalledExactlyOnceWith('order-1', signal);
    const [released] = stock.release.mock.invocationCallOrder;
    expect(released).toBeLessThan(orders.deleteAbandoned.mock.invocationCallOrder[0]!);
    expect(baskets.removeOrdered).not.toHaveBeenCalled();
  };

  it.each([{ short: [] }, 'order_closed' as const])('is removed: %o', async (outcome) => {
    stock.reserve.mockResolvedValue(outcome);
    await expect(place()).rejects.toMatchObject({ code: 'not_enough_stock' });
    expectDiscarded();
  });

  it('is removed when the shop closed meanwhile, without holding anything', async () => {
    shops.findMany.mockResolvedValue(new Map());
    await expect(place()).rejects.toMatchObject({ code: 'nothing_to_order' });
    expect(stock.reserve).not.toHaveBeenCalled();
    expectDiscarded();
  });

  it('counts when the same request succeeded at the same time', async () => {
    stock.reserve.mockResolvedValue({ short: [] });
    orders.moveTo.mockResolvedValue('pending_payment');
    await expect(place()).resolves.toMatchObject({ status: 'pending_payment' });
    expect(stock.release).not.toHaveBeenCalled();
  });

  it('gives stock back when the same request was refused at the same time', async () => {
    for (const state of ['abandoned', undefined] as const) {
      orders.moveTo.mockResolvedValue(state);
      await expect(place()).rejects.toMatchObject({ code: 'not_enough_stock' });
    }
    expect(stock.release).toHaveBeenCalledTimes(2);
    orders.create.mockResolvedValue(undefined);
    await expect(place()).rejects.toMatchObject({ code: 'not_enough_stock' });
  });

  it('keeps everything for the next attempt when a step fails', async () => {
    stock.reserve.mockRejectedValue(new Error('down'));
    await expect(place()).rejects.toThrow('down');
    stock.reserve.mockResolvedValue('order_changed');
    await expect(place()).rejects.toThrow('stock is held for other items');
    expect(orders.moveTo).not.toHaveBeenCalled();
    expect(stock.release).not.toHaveBeenCalled();
  });
});
