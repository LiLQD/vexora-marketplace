import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeCursor } from '../../../shared/paging/page.js';
import type { Authors, PublicProducts, Purchases, ReviewRepository } from '../domain/review.js';
import { BrowseReviews } from './browse-reviews.js';
import { ManageOwnReview } from './manage-own-review.js';

const [BUYER, OTHER, PRODUCT] = ['a', 'b', 'c'].map(
  (x) => `${x.repeat(8)}-5d0f-4c57-9b1c-0a7d6a1f2b3c`,
) as [string, string, string];
const at = new Date('2026-01-01T00:00:00Z');
const REVIEW = {
  id: OTHER,
  rating: 4,
  text: 'Tốt',
  createdAt: at,
  updatedAt: at,
  reply: null,
  hiddenReason: null,
};

const save = vi.fn<ReviewRepository['save']>();
const find = vi.fn<ReviewRepository['find']>();
const remove = vi.fn<ReviewRepository['remove']>();
const summarize = vi.fn<ReviewRepository['summarize']>();
const list = vi.fn<ReviewRepository['list']>();
const include = vi.fn<Purchases['include']>();
const products = vi.fn<PublicProducts['findMany']>();
const names = vi.fn<Authors['findMany']>();
const own = new ManageOwnReview({ save, find, remove }, { include });
const browse = new BrowseReviews({ summarize, list }, { findMany: products }, { findMany: names });
const { signal } = new AbortController();

beforeEach(() => {
  save.mockReset().mockResolvedValue(REVIEW);
  find.mockReset().mockResolvedValue(REVIEW);
  remove.mockReset().mockResolvedValue('removed');
  summarize.mockReset().mockResolvedValue({ count: 2, average: 4.5 });
  list.mockReset().mockResolvedValue([]);
  include.mockReset().mockResolvedValue(true);
  products.mockReset().mockResolvedValue(new Map([[PRODUCT, {}]]));
  names.mockReset().mockResolvedValue(new Map());
});

describe('writing a review', () => {
  it.each([
    ['the lowest rating without a text', { rating: 1, text: undefined }, { rating: 1, text: '' }],
    [
      'the highest rating with a tidy text',
      { rating: 5, text: '  Đẹp\r\nBền ' },
      { rating: 5, text: 'Đẹp\nBền' },
    ],
    [
      'the longest text, counted in characters',
      { rating: 3, text: '😀'.repeat(1_000) },
      { rating: 3, text: '😀'.repeat(1_000) },
    ],
  ])('accepts %s', async (_, input, saved) => {
    await expect(own.save(BUYER, PRODUCT, input, signal)).resolves.toBe(REVIEW);
    expect(include).toHaveBeenCalledExactlyOnceWith(BUYER, PRODUCT, signal);
    expect(save).toHaveBeenCalledExactlyOnceWith(BUYER, PRODUCT, saved, signal);
  });

  it.each([
    [{ rating: undefined, text: 'x' }, ['rating']],
    [{ rating: 0, text: 'x' }, ['rating']],
    [{ rating: 6, text: 'x' }, ['rating']],
    [{ rating: 1.5, text: 'x' }, ['rating']],
    [{ rating: 5, text: 'x'.repeat(1_001) }, ['text']],
    [{ rating: 5, text: 'a\u202eb' }, ['text']],
    [{ rating: 9, text: 'a\0b' }, ['rating', 'text']],
  ])('refuses invalid fields (%#)', async (input, fields) => {
    const error = await own.save(BUYER, PRODUCT, input, signal).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'validation_failed' });
    expect(Object.keys((error as { fields: object }).fields)).toEqual(fields);
    expect(include).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses products that the buyer did not receive', async () => {
    include.mockResolvedValue(false);
    for (const id of [PRODUCT, 'x']) {
      const attempt = own.save(BUYER, id, { rating: 5, text: '' }, signal);
      await expect(attempt).rejects.toMatchObject({ code: 'product_not_received' });
    }
    expect(include).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it('reports that a hidden review cannot change', async () => {
    save.mockResolvedValue('review_hidden');
    remove.mockResolvedValue('review_hidden');
    const edit = own.save(BUYER, PRODUCT, { rating: 5, text: '' }, signal);
    await expect(edit).rejects.toMatchObject({ kind: 'conflict', code: 'review_hidden' });
    const removal = own.remove(BUYER, PRODUCT, signal);
    await expect(removal).rejects.toMatchObject({ kind: 'conflict', code: 'review_hidden' });
  });
});

describe('the own review', () => {
  it('is found, or missing', async () => {
    await expect(own.find(BUYER, PRODUCT, signal)).resolves.toBe(REVIEW);
    find.mockResolvedValue(undefined);
    for (const id of [PRODUCT, 'x']) {
      await expect(own.find(BUYER, id, signal)).rejects.toMatchObject({ code: 'review_not_found' });
    }
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('can be removed, and malformed IDs have none', async () => {
    await own.remove(BUYER, 'x', signal);
    expect(remove).not.toHaveBeenCalled();
    await own.remove(BUYER, PRODUCT, signal);
    expect(remove).toHaveBeenCalledExactlyOnceWith(BUYER, PRODUCT, signal);
  });
});

describe('browsing reviews', () => {
  it('shows names, but never who has none', async () => {
    const second = { ...REVIEW, id: PRODUCT, buyerId: OTHER };
    list.mockResolvedValue([{ ...REVIEW, buyerId: BUYER }, second]);
    names.mockResolvedValue(new Map([[BUYER, 'An']]));
    const { buyerId: _, ...anonymous } = second;
    await expect(browse.list(PRODUCT.toUpperCase(), undefined, signal)).resolves.toEqual({
      summary: { count: 2, average: 4.5 },
      items: [
        { ...REVIEW, authorName: 'An' },
        { ...anonymous, authorName: null },
      ],
      nextCursor: null,
    });
    expect(names).toHaveBeenCalledExactlyOnceWith([BUYER, OTHER], signal);
    expect(list).toHaveBeenCalledExactlyOnceWith(PRODUCT, undefined, 21, signal);
  });

  it('continues behind the last review of a full page', async () => {
    list.mockResolvedValue(Array(21).fill({ ...REVIEW, buyerId: BUYER }));
    const cursor = writeCursor({ at, id: REVIEW.id });
    const page = await browse.list(PRODUCT, cursor, signal);
    expect(page.items).toHaveLength(20);
    expect(page.nextCursor).toBe(cursor);
    expect(list).toHaveBeenCalledExactlyOnceWith(PRODUCT, { at, id: REVIEW.id }, 21, signal);
  });

  it('hides the reviews of products that are not public', async () => {
    products.mockResolvedValue(new Map());
    for (const id of [PRODUCT, 'x']) {
      const attempt = browse.list(id, undefined, signal);
      await expect(attempt).rejects.toMatchObject({ code: 'product_not_found' });
    }
    expect(summarize).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses unknown cursors', async () => {
    const attempt = browse.list(PRODUCT, 'x', signal);
    await expect(attempt).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
