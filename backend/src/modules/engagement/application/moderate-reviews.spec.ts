import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeCursor } from '../../../shared/paging/page.js';
import type { ModerationRepository } from '../domain/moderation.js';
import type { ProductShops, Sellers } from '../domain/reply.js';
import { ModerateReviews } from './moderate-reviews.js';

const [ADMIN, BUYER, REVIEW, PRODUCT] = ['a', 'b', 'c', 'd'].map(
  (x) => `${x.repeat(8)}-5d0f-4c57-9b1c-0a7d6a1f2b3c`,
) as [string, string, string, string];
const at = new Date('2026-01-01T00:00:00Z');
const FOUND = {
  id: REVIEW,
  buyerId: BUYER,
  productId: PRODUCT,
  rating: 1,
  text: 'x',
  createdAt: at,
  updatedAt: at,
  reply: null,
  hiddenAt: at,
  hiddenReason: 'Spam',
};

const find = vi.fn<ModerationRepository['find']>();
const history = vi.fn<ModerationRepository['history']>();
const listHidden = vi.fn<ModerationRepository['listHidden']>();
const changeStatus = vi.fn<ModerationRepository['changeStatus']>();
const findSeller = vi.fn<Sellers['find']>();
const findShop = vi.fn<ProductShops['find']>();
const moderation = new ModerateReviews(
  { find, history, listHidden, changeStatus },
  { find: findSeller },
  { find: findShop },
);
const { signal } = new AbortController();
const input = {
  actorId: ADMIN,
  reviewId: REVIEW,
  status: 'hidden',
  reason: 'Spam',
  requestId: 'r',
};

beforeEach(() => {
  find.mockReset().mockResolvedValue(FOUND);
  history.mockReset().mockResolvedValue([]);
  listHidden.mockReset().mockResolvedValue([]);
  changeStatus.mockReset().mockResolvedValue(FOUND);
  findSeller.mockReset().mockResolvedValue(undefined);
  findShop.mockReset().mockResolvedValue('shop');
});

describe('changing the status of a review', () => {
  it.each(['hidden', 'visible'])('can make it %s, with a tidy reason', async (status) => {
    const attempt = moderation.changeStatus({ ...input, status, reason: ' a\r\nb ' }, signal);
    await expect(attempt).resolves.toBe(FOUND);
    const change = { ...input, status, reason: 'a\nb' };
    expect(changeStatus).toHaveBeenCalledExactlyOnceWith(change, signal);
  });

  it.each([
    [{ status: '' }, ['status']],
    [{ status: 'Hidden' }, ['status']],
    [{ reason: ' ' }, ['reason']],
    [{ reason: 'x'.repeat(501) }, ['reason']],
    [{ reason: 'a\0b' }, ['reason']],
    [{ status: 'gone', reason: '' }, ['status', 'reason']],
  ])('refuses invalid fields (%#)', async (invalid, fields) => {
    const error = await moderation
      .changeStatus({ ...input, ...invalid }, signal)
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'validation_failed' });
    expect(Object.keys((error as { fields: object }).fields)).toEqual(fields);
    expect(find).not.toHaveBeenCalled();
  });

  it('is up to another admin for their own review', async () => {
    find.mockResolvedValue({ ...FOUND, buyerId: ADMIN });
    const attempt = moderation.changeStatus(input, signal);
    await expect(attempt).rejects.toMatchObject({ code: 'own_review' });
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it('is up to another admin for reviews of their shop, also when it is suspended', async () => {
    for (const approved of [true, false]) {
      findSeller.mockResolvedValue({ shopId: 'shop', approved });
      const attempt = moderation.changeStatus(input, signal);
      await expect(attempt).rejects.toMatchObject({ code: 'own_shop' });
    }
    expect(findSeller).toHaveBeenLastCalledWith(ADMIN, signal);
    expect(findShop).toHaveBeenLastCalledWith(PRODUCT, signal);
    expect(changeStatus).not.toHaveBeenCalled();
    findSeller.mockResolvedValue({ shopId: 'other', approved: true });
    await expect(moderation.changeStatus(input, signal)).resolves.toBe(FOUND);
  });

  it.each(['review_not_found', 'review_already_hidden', 'review_not_hidden'] as const)(
    'reports %s',
    async (code) => {
      changeStatus.mockResolvedValue(code);
      await expect(moderation.changeStatus(input, signal)).rejects.toMatchObject({ code });
    },
  );
});

describe('looking at reviews', () => {
  it('shows one with its latest changes', async () => {
    await expect(moderation.view(REVIEW, signal)).resolves.toEqual({ review: FOUND, history: [] });
    expect(history).toHaveBeenCalledExactlyOnceWith(REVIEW, 50, signal);
  });

  it('reports unknown and malformed IDs', async () => {
    find.mockResolvedValue(undefined);
    for (const reviewId of [REVIEW, 'x']) {
      for (const attempt of [
        moderation.view(reviewId, signal),
        moderation.changeStatus({ ...input, reviewId }, signal),
      ]) {
        await expect(attempt).rejects.toMatchObject({ code: 'review_not_found' });
      }
    }
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('lists hidden ones in pages, by the time they were hidden', async () => {
    const hiddenAt = new Date('2026-02-01T00:00:00Z');
    listHidden.mockResolvedValue(Array(21).fill({ ...FOUND, hiddenAt }));
    const cursor = writeCursor({ at: hiddenAt, id: REVIEW });
    const page = await moderation.listHidden(cursor, signal);
    expect(page.items).toHaveLength(20);
    expect(page.nextCursor).toBe(cursor);
    expect(listHidden).toHaveBeenCalledExactlyOnceWith({ at: hiddenAt, id: REVIEW }, 21, signal);
    const attempt = moderation.listHidden('x', signal);
    await expect(attempt).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
