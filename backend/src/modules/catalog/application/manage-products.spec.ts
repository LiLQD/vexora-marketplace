import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { Product, ProductRepository, Sellers } from '../domain/product.js';
import { ManageProducts } from './manage-products.js';

const USER = '11111111-2222-4333-8444-abcdefabcdef';
const SHOP = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const ID = 'aaaaaaaa-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const CATEGORY = 'cccccccc-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const details = { name: 'Túi vải', description: 'Handmade', price: vnd(150_000) };
const product: Product = {
  ...details,
  id: ID,
  status: 'draft',
  category: null,
  stock: { quantity: 10, reserved: 3 },
  createdAt: new Date('2026-12-28T01:02:03.456Z'),
  updatedAt: new Date(),
};
const create = vi.fn<ProductRepository['create']>();
const list = vi.fn<ProductRepository['list']>();
const find = vi.fn<ProductRepository['find']>();
const update = vi.fn<ProductRepository['update']>();
const setQuantity = vi.fn<ProductRepository['setQuantity']>();
const findSeller = vi.fn<Sellers['find']>();
const products = new ManageProducts(
  { create, list, find, update, setQuantity },
  { find: findSeller },
);
const { signal } = new AbortController();
const missing = { kind: 'not_found', code: 'product_not_found' };
const noShop = { kind: 'conflict', code: 'shop_not_approved' };

beforeEach(() => {
  create.mockReset().mockResolvedValue(product);
  list.mockReset().mockResolvedValue([]);
  find.mockReset().mockResolvedValue(product);
  update.mockReset().mockResolvedValue(product);
  setQuantity.mockReset().mockResolvedValue(product);
  findSeller.mockReset().mockResolvedValue({ shopId: SHOP, approved: true });
});

describe('creating and updating', () => {
  it.each([
    ['a blank name', { name: ' ' }, 'name'],
    ['a long name', { name: 'x'.repeat(121) }, 'name'],
    ['a line break in the name', { name: 'a\nb' }, 'name'],
    ['a blank description', { description: '\n' }, 'description'],
    ['a long description', { description: 'x'.repeat(5_001) }, 'description'],
    ['a control character', { description: 'a\0b' }, 'description'],
    ['a price that is too low', { price: 999 }, 'price'],
    ['a price that is too high', { price: 1_000_000_001 }, 'price'],
    ['a fraction', { price: 1_000.5 }, 'price'],
    ['a negative price', { price: -5_000 }, 'price'],
    ['an empty category', { categoryId: '' }, 'category_id'],
    ['a category that is not an ID', { categoryId: 'bags' }, 'category_id'],
  ])('refuse %s', async (_name, input, field) => {
    const refusal = { code: 'validation_failed', fields: { [field]: expect.any(String) } };
    await expect(products.create(USER, { ...details, ...input }, signal)).rejects.toMatchObject(
      refusal,
    );
    await expect(products.update(USER, ID, input, signal)).rejects.toMatchObject(refusal);
    expect(findSeller).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: ` ${'🔑'.repeat(120)} ` }, { name: '🔑'.repeat(120) }],
    [{ description: 'Bags.\r\nHats. ' }, { description: 'Bags.\nHats.' }],
    [{ price: 1_000 }, { price: 1_000 }],
    [{ categoryId: CATEGORY }, { categoryId: CATEGORY }],
    [{ price: 1_000_000_000 }, { price: 1_000_000_000 }],
  ])('accept %j', async (input, saved) => {
    await expect(products.create(USER, { ...details, ...input }, signal)).resolves.toBe(product);
    expect(create).toHaveBeenCalledExactlyOnceWith(SHOP, { ...details, ...saved }, signal);
    await expect(products.update(USER, ID.toUpperCase(), input, signal)).resolves.toBe(product);
    expect(update).toHaveBeenCalledExactlyOnceWith(SHOP, ID, saved, signal);
  });

  it('need every field to create, and one to update', async () => {
    await expect(products.create(USER, {}, signal)).rejects.toMatchObject({
      fields: { name: 'is required', description: 'is required', price: 'is required' },
    });
    await expect(products.update(USER, ID, {}, signal)).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(update).not.toHaveBeenCalled();
  });
});

describe('the seller', () => {
  it.each([undefined, { shopId: SHOP, approved: false }])(
    'cannot create or publish with the shop %j',
    async (seller) => {
      findSeller.mockResolvedValue(seller);
      await expect(products.create(USER, details, signal)).rejects.toMatchObject(noShop);
      const publishing = products.setStatus(USER, ID, 'published', signal);
      await expect(publishing).rejects.toMatchObject(noShop);
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it('can still see, edit, and take back products of a suspended shop', async () => {
    findSeller.mockResolvedValue({ shopId: SHOP, approved: false });
    await expect(products.find(USER, ID, signal)).resolves.toBe(product);
    await expect(products.update(USER, ID, { name: 'New' }, signal)).resolves.toBe(product);
    await expect(products.setStatus(USER, ID, 'draft', signal)).resolves.toBe(product);
    expect(update).toHaveBeenLastCalledWith(SHOP, ID, { status: 'draft' }, signal);
  });

  it('finds only products of the own shop', async () => {
    const attempts = [
      (id: string) => products.find(USER, id, signal),
      (id: string) => products.update(USER, id, { name: 'New' }, signal),
      (id: string) => products.setStatus(USER, id, 'draft', signal),
    ];
    for (const attempt of attempts) await expect(attempt('x')).rejects.toMatchObject(missing);
    expect(findSeller).not.toHaveBeenCalled();
    find.mockResolvedValue(undefined);
    update.mockResolvedValue(undefined);
    for (const attempt of attempts) await expect(attempt(ID)).rejects.toMatchObject(missing);
    findSeller.mockResolvedValue(undefined);
    for (const attempt of attempts) await expect(attempt(ID)).rejects.toMatchObject(missing);
  });
});

it('publishes, and refuses an unknown status', async () => {
  await expect(products.setStatus(USER, ID, 'published', signal)).resolves.toBe(product);
  expect(update).toHaveBeenCalledExactlyOnceWith(SHOP, ID, { status: 'published' }, signal);
  await expect(products.setStatus(USER, ID, 'sold', signal)).rejects.toMatchObject({
    fields: { status: expect.any(String) },
  });
});

describe('stock', () => {
  const set = (quantity?: number, expected?: number, id = ID) =>
    products.setQuantity(USER, id, { quantity, expected }, signal);

  it('is set for the own product, also in a suspended shop', async () => {
    findSeller.mockResolvedValue({ shopId: SHOP, approved: false });
    await expect(set(0, 1_000_000, ID.toUpperCase())).resolves.toBe(product);
    const change = { quantity: 0, expected: 1_000_000 };
    expect(setQuantity).toHaveBeenCalledExactlyOnceWith(SHOP, ID, change, signal);
  });

  it.each([
    [undefined, 5, 'quantity'],
    [-1, 5, 'quantity'],
    [1_000_001, 5, 'quantity'],
    [1.5, 5, 'quantity'],
    [5, undefined, 'expected_quantity'],
    [5, -1, 'expected_quantity'],
  ])('refuses the quantity %s when %s is expected', async (quantity, expected, field) => {
    await expect(set(quantity, expected)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(setQuantity).not.toHaveBeenCalled();
  });

  it('explains conflicts and missing products', async () => {
    for (const code of ['stock_changed', 'stock_reserved'] as const) {
      setQuantity.mockResolvedValue(code);
      await expect(set(5, 10)).rejects.toMatchObject({ kind: 'conflict', code });
    }
    setQuantity.mockResolvedValue(undefined);
    await expect(set(5, 10)).rejects.toMatchObject(missing);
    await expect(set(5, 10, 'x')).rejects.toMatchObject(missing);
  });
});

it('explains missing and unknown categories', async () => {
  const unknown = { code: 'validation_failed', fields: { category_id: expect.any(String) } };
  create.mockResolvedValue('category_not_found');
  update.mockResolvedValue('category_not_found');
  const input = { ...details, categoryId: CATEGORY };
  await expect(products.create(USER, input, signal)).rejects.toMatchObject(unknown);
  await expect(products.update(USER, ID, input, signal)).rejects.toMatchObject(unknown);
  update.mockResolvedValue('category_required');
  await expect(products.setStatus(USER, ID, 'published', signal)).rejects.toMatchObject({
    kind: 'conflict',
    code: 'category_required',
  });
});

it('lists in pages, and nothing without a shop', async () => {
  list.mockResolvedValue(Array.from({ length: 21 }, () => product));
  const page = await products.list(USER, undefined, signal);
  expect(page.items).toHaveLength(20);
  expect(list).toHaveBeenLastCalledWith(SHOP, undefined, 21, signal);
  list.mockResolvedValue([product]);
  const last = await products.list(USER, page.nextCursor!, signal);
  expect(list).toHaveBeenLastCalledWith(SHOP, { at: product.createdAt, id: ID }, 21, signal);
  expect(last).toEqual({ items: [product], nextCursor: null });

  await expect(products.list(USER, 'x', signal)).rejects.toMatchObject({
    fields: { cursor: expect.any(String) },
  });
  findSeller.mockResolvedValue(undefined);
  await expect(products.list(USER, undefined, signal)).resolves.toEqual({
    items: [],
    nextCursor: null,
  });
});
