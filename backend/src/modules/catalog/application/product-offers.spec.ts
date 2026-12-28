import { expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type { ProductOfferRepository } from '../domain/product-offer.js';
import type { PublicShops } from '../domain/public-product.js';
import { ProductOffers } from './product-offers.js';

const open = { id: 'open', name: 'Lúa Mới', slug: 'lua-moi' };
const product = (id: string, shopId: string) => ({
  id,
  shopId,
  name: 'Túi vải',
  price: vnd(150_000),
  available: 3,
});
const findProducts = vi.fn<ProductOfferRepository['findMany']>();
const findShops = vi.fn<PublicShops['findMany']>();
const offers = new ProductOffers({ findMany: findProducts }, { findMany: findShops });
const { signal } = new AbortController();

it('returns products of open shops only, and asks about each shop once', async () => {
  findProducts.mockResolvedValue([
    product('a', 'open'),
    product('b', 'closed'),
    product('c', 'open'),
  ]);
  findShops.mockResolvedValue(new Map([['open', open]]));
  const found = await offers.findMany(['a', 'b', 'c', 'gone'], signal);
  const { shopId: _, ...a } = product('a', 'open');
  expect([...found]).toEqual([
    ['a', { ...a, shop: open }],
    ['c', { ...a, id: 'c', shop: open }],
  ]);
  expect(findShops).toHaveBeenCalledExactlyOnceWith(['open', 'closed'], signal);
});

it('asks nothing about no products', async () => {
  findProducts.mockReset();
  expect((await offers.findMany([], signal)).size).toBe(0);
  expect(findProducts).not.toHaveBeenCalled();
});
