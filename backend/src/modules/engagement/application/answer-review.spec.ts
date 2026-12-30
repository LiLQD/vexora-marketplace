import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductShops, ReplyRepository, Sellers } from '../domain/reply.js';
import { AnswerReview } from './answer-review.js';

const [SELLER, REVIEW, PRODUCT] = ['a', 'b', 'c'].map(
  (x) => `${x.repeat(8)}-5d0f-4c57-9b1c-0a7d6a1f2b3c`,
) as [string, string, string];
const at = new Date('2026-01-01T00:00:00Z');
const REPLY = { text: 'Cảm ơn', createdAt: at, updatedAt: at };

const findProductId = vi.fn<ReplyRepository['findProductId']>();
const saveReply = vi.fn<ReplyRepository['saveReply']>();
const removeReply = vi.fn<ReplyRepository['removeReply']>();
const findSeller = vi.fn<Sellers['find']>();
const findShop = vi.fn<ProductShops['find']>();
const answers = new AnswerReview(
  { findProductId, saveReply, removeReply },
  { find: findSeller },
  { find: findShop },
);
const { signal } = new AbortController();

beforeEach(() => {
  findProductId.mockReset().mockResolvedValue(PRODUCT);
  saveReply.mockReset().mockResolvedValue(REPLY);
  removeReply.mockReset().mockResolvedValue();
  findSeller.mockReset().mockResolvedValue({ shopId: 'mine', approved: true });
  findShop.mockReset().mockResolvedValue('mine');
});

/** Both changes follow the same rules about who may make them. */
const changes = [
  ['saving', () => answers.save(SELLER, REVIEW, 'x', signal)],
  ['removing', () => answers.remove(SELLER, REVIEW, signal)],
] as const;
const expectNoChange = () => {
  expect(saveReply).not.toHaveBeenCalled();
  expect(removeReply).not.toHaveBeenCalled();
};

describe('answering a review', () => {
  it.each([
    ['a tidy text', '  Cảm\r\nơn ', 'Cảm\nơn'],
    ['the longest text', '😀'.repeat(1_000), '😀'.repeat(1_000)],
  ])('accepts %s', async (_, text, saved) => {
    await expect(answers.save(SELLER, REVIEW, text, signal)).resolves.toBe(REPLY);
    expect(findSeller).toHaveBeenCalledExactlyOnceWith(SELLER, signal);
    expect(findProductId).toHaveBeenCalledExactlyOnceWith(REVIEW, signal);
    expect(findShop).toHaveBeenCalledExactlyOnceWith(PRODUCT, signal);
    expect(saveReply).toHaveBeenCalledExactlyOnceWith(REVIEW, saved, signal);
  });

  it.each(['', ' \n ', 'x'.repeat(1_001), 'a\u202eb'])(
    'refuses invalid texts (%#)',
    async (text) => {
      const attempt = answers.save(SELLER, REVIEW, text, signal);
      await expect(attempt).rejects.toMatchObject({
        code: 'validation_failed',
        fields: { text: expect.any(String) },
      });
      expectNoChange();
    },
  );

  it('reports a review that was hidden or removed meanwhile', async () => {
    saveReply.mockResolvedValue(undefined);
    const attempt = answers.save(SELLER, REVIEW, 'x', signal);
    await expect(attempt).rejects.toMatchObject({ code: 'review_not_found' });
  });

  it('can be undone', async () => {
    await answers.remove(SELLER, REVIEW, signal);
    expect(removeReply).toHaveBeenCalledExactlyOnceWith(REVIEW, signal);
  });
});

describe.each(changes)('%s a reply', (_, change) => {
  it('needs an approved shop', async () => {
    for (const seller of [undefined, { shopId: 'mine', approved: false }]) {
      findSeller.mockResolvedValue(seller);
      await expect(change()).rejects.toMatchObject({ code: 'shop_not_approved' });
    }
    expectNoChange();
  });

  it('is refused for reviews of other shops, and for unknown ones', async () => {
    findShop.mockResolvedValueOnce('other').mockResolvedValueOnce(undefined);
    for (let i = 0; i < 2; i++) {
      await expect(change()).rejects.toMatchObject({ code: 'review_not_found' });
    }
    findProductId.mockResolvedValue(undefined);
    await expect(change()).rejects.toMatchObject({ code: 'review_not_found' });
    expectNoChange();
  });
});

it('never looks up malformed IDs', async () => {
  for (const attempt of [
    answers.save(SELLER, 'x', 'x', signal),
    answers.remove(SELLER, 'x', signal),
  ]) {
    await expect(attempt).rejects.toMatchObject({ code: 'review_not_found' });
  }
  expect(findProductId).not.toHaveBeenCalled();
});
