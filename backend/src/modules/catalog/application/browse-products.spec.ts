import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type {
  PublicShops,
  PublishedProduct,
  PublishedProductRepository,
} from '../domain/public-product.js';
import { BrowseProducts } from './browse-products.js';

const idOf = (n: number) => `aaaaaaaa-5d0f-4c57-9b1c-${String(n).padStart(12, '0')}`;
const CATEGORY = 'cccccccc-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const open = { id: 'open', name: 'Lúa Mới', slug: 'lua-moi' };
const product = (n: number, shopId = 'open'): PublishedProduct => ({
  id: idOf(n),
  shopId,
  name: `Product ${n}`,
  description: 'Handmade',
  price: vnd(150_000),
  category: null,
  inStock: true,
  publishedAt: new Date(Date.UTC(2026, 0, 1) - n * 1_000),
});

let stored: PublishedProduct[];
const list = vi.fn<PublishedProductRepository['list']>();
const find = vi.fn<PublishedProductRepository['find']>();
const findCategoryId = vi.fn<PublishedProductRepository['findCategoryId']>();
const findBySlug = vi.fn<PublicShops['findBySlug']>();
const findMany = vi.fn<PublicShops['findMany']>();
const browse = new BrowseProducts({ list, find, findCategoryId }, { findBySlug, findMany });
const { signal } = new AbortController();

beforeEach(() => {
  stored = [];
  list.mockReset().mockImplementation((_filter, after, limit) => {
    const start = after ? stored.findIndex(({ id }) => id === after.id) + 1 : 0;
    return Promise.resolve(stored.slice(start, start + limit));
  });
  find.mockReset().mockResolvedValue(product(1));
  findCategoryId.mockReset().mockResolvedValue(CATEGORY);
  findBySlug.mockReset().mockResolvedValue(open);
  findMany.mockReset().mockImplementation((ids) => {
    return Promise.resolve(new Map(ids.includes('open') ? [['open', open]] : []));
  });
});

const store = (shops: string[]) => {
  stored = shops.map((shop, i) => product(i + 1, shop));
};
const repeat = (count: number, shop: string) => Array<string>(count).fill(shop);
/** Follows the cursors to the end, as a client does. */
async function pages() {
  const sizes: number[] = [];
  const seen: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await browse.list({ cursor }, signal);
    sizes.push(page.items.length);
    seen.push(...page.items.map(({ id }) => id));
    if (page.nextCursor === null) return { sizes, seen };
    cursor = page.nextCursor;
  }
}

describe('browsing', () => {
  it.each([
    ['nothing', [], [0]],
    ['one full page', repeat(20, 'open'), [20]],
    ['one more than a page', repeat(21, 'open'), [20, 1]],
    ['only closed shops', repeat(30, 'closed'), [0]],
    ['closed shops first', [...repeat(50, 'closed'), ...repeat(5, 'open')], [5]],
    ['closed shops last', [...repeat(5, 'open'), ...repeat(50, 'closed')], [5]],
    [
      'closed shops in between',
      repeat(60, '').map((_, i) => (i % 2 ? 'open' : 'closed')),
      [20, 10],
    ],
    ['many products of closed shops', [...repeat(150, 'closed'), 'open'], [0, 1]],
  ])('shows every open product once: %s', async (_name, shops, sizes) => {
    store(shops);
    const result = await pages();
    const visible = stored.filter(({ shopId }) => shopId === 'open').map(({ id }) => id);
    expect(result).toEqual({ sizes, seen: visible });
  });

  it('reads at most five times for one request', async () => {
    store(repeat(1_000, 'closed'));
    const page = await browse.list({}, signal);
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(list).toHaveBeenCalledTimes(5);
    // The shop is asked about once, not for every product.
    expect(findMany).toHaveBeenCalledExactlyOnceWith(['closed'], signal);
  });

  it('adds the shop to each product', async () => {
    store(['open']);
    const { items } = await browse.list({}, signal);
    expect(items).toEqual([{ ...stored[0], shop: open }]);
    expect(list).toHaveBeenCalledExactlyOnceWith({}, undefined, 21, signal);
  });

  it('filters by category and shop, and asks about the shop once', async () => {
    store(['open']);
    const { items } = await browse.list({ category: 'bags', shop: 'lua-moi' }, signal);
    expect(items).toHaveLength(1);
    const filter = { categoryId: CATEGORY, shopId: 'open' };
    expect(list).toHaveBeenCalledExactlyOnceWith(filter, undefined, 21, signal);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('refuses unknown filters and cursors', async () => {
    const missing = { kind: 'not_found', code: 'category_not_found' };
    for (const category of ['', 'No', 'a\0b']) {
      await expect(browse.list({ category }, signal)).rejects.toMatchObject(missing);
    }
    expect(findCategoryId).not.toHaveBeenCalled();
    findCategoryId.mockResolvedValue(undefined);
    await expect(browse.list({ category: 'bags' }, signal)).rejects.toMatchObject(missing);
    findBySlug.mockResolvedValue(undefined);
    await expect(browse.list({ shop: 'closed' }, signal)).rejects.toMatchObject({
      kind: 'not_found',
      code: 'shop_not_found',
    });
    await expect(browse.list({ cursor: 'x' }, signal)).rejects.toMatchObject({
      fields: { cursor: expect.any(String) },
    });
    expect(list).not.toHaveBeenCalled();
  });

  it('shows nothing when shops cannot be checked', async () => {
    store(['open']);
    findMany.mockRejectedValue(new Error('down'));
    await expect(browse.list({}, signal)).rejects.toThrow('down');
    await expect(browse.find(idOf(1), signal)).rejects.toThrow('down');
  });
});

describe('one product', () => {
  it('is shown with its shop', async () => {
    const found = await browse.find(idOf(1), signal);
    expect(found).toEqual({ ...product(1), shop: open });
  });

  it('looks the same when unknown, unpublished, or of a closed shop', async () => {
    const missing = { kind: 'not_found', code: 'product_not_found', message: 'Product not found' };
    await expect(browse.find('x', signal)).rejects.toMatchObject(missing);
    expect(find).not.toHaveBeenCalled();
    find.mockResolvedValueOnce(undefined).mockResolvedValueOnce(product(1, 'closed'));
    await expect(browse.find(idOf(1), signal)).rejects.toMatchObject(missing);
    await expect(browse.find(idOf(1), signal)).rejects.toMatchObject(missing);
  });
});
