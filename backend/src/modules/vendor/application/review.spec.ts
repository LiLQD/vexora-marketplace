import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewedShop,
  ShopOwners,
  ShopReviewNotifier,
  ShopReviewRepository,
} from '../domain/shop-review.js';
import { ListShops } from './list-shops.js';
import { ReviewShop } from './review-shop.js';

const ADMIN = '11111111-2222-4333-8444-abcdefabcdef';
const OWNER = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const SHOP = 'aaaaaaaa-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const shop: ReviewedShop = {
  id: SHOP,
  ownerId: OWNER,
  name: 'Lúa Mới',
  slug: 'lua-moi',
  description: 'Handmade bags',
  status: 'pending',
  rejectionReason: null,
  suspensionReason: null,
  approvedAt: null,
  version: 3,
  submittedAt: new Date('2026-12-28T01:02:03.456Z'),
  createdAt: new Date(),
  updatedAt: new Date(),
};
const list = vi.fn<ShopReviewRepository['list']>();
const findOwner = vi.fn<ShopReviewRepository['findOwner']>();
const review = vi.fn<ShopReviewRepository['review']>();
const find = vi.fn<ShopOwners['find']>();
const shopApproved = vi.fn<ShopReviewNotifier['shopApproved']>();
const shopRejected = vi.fn<ShopReviewNotifier['shopRejected']>();
const shops = { list, findOwner, review };
const { signal } = new AbortController();

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
  findOwner.mockReset().mockResolvedValue(OWNER);
  review.mockReset().mockResolvedValue(shop);
  find.mockReset().mockResolvedValue({ email: 'owner@example.com', active: true });
  shopApproved.mockReset().mockResolvedValue();
  shopRejected.mockReset().mockResolvedValue();
});

describe('ReviewShop', () => {
  const useCase = new ReviewShop(shops, { find }, { shopApproved, shopRejected });
  const execute = (input = {}) =>
    useCase.execute(
      {
        reviewerId: ADMIN,
        shopId: SHOP.toUpperCase(),
        decision: 'approved',
        reason: '',
        version: '3',
        requestId: 'request',
        ...input,
      },
      signal,
    );
  const rejection = { decision: 'rejected', reason: ' Too vague.\r\nAdd photos. ' };
  const saved = { shopId: SHOP, reviewerId: ADMIN, version: '3', requestId: 'request' };

  it('approves and tells the owner', async () => {
    await expect(execute()).resolves.toEqual({ shop, notified: true });
    const expected = { ...saved, decision: 'approved', reason: null };
    expect(review).toHaveBeenCalledExactlyOnceWith(expected, signal);
    expect(shopApproved).toHaveBeenCalledExactlyOnceWith(
      'owner@example.com',
      shop.name,
      expect.any(AbortSignal),
    );
    expect(shopRejected).not.toHaveBeenCalled();
  });

  it('rejects and tells the owner why', async () => {
    await expect(execute(rejection)).resolves.toEqual({ shop, notified: true });
    const reason = 'Too vague.\nAdd photos.';
    const expected = { ...saved, decision: 'rejected', reason };
    expect(review).toHaveBeenCalledExactlyOnceWith(expected, signal);
    expect(shopRejected).toHaveBeenCalledExactlyOnceWith(
      'owner@example.com',
      shop.name,
      reason,
      expect.any(AbortSignal),
    );
    expect(shopApproved).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown decision', { decision: 'pending' }, 'decision'],
    ['a rejection without a reason', { decision: 'rejected', reason: ' \n' }, 'reason'],
    ['a long reason', { decision: 'rejected', reason: 'x'.repeat(501) }, 'reason'],
    ['a control character', { decision: 'rejected', reason: 'a\0b' }, 'reason'],
    ['an approval with a reason', { reason: 'Nice' }, 'reason'],
    ['a missing version', { version: '' }, 'version'],
  ])('refuses %s', async (_name, input, field) => {
    await expect(execute(input)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(findOwner).not.toHaveBeenCalled();
  });

  it('refuses unknown shops and the own shop', async () => {
    await expect(execute({ shopId: 'x' })).rejects.toMatchObject({ code: 'shop_not_found' });
    findOwner.mockResolvedValueOnce(undefined);
    await expect(execute()).rejects.toMatchObject({ code: 'shop_not_found' });
    for (const input of [{}, rejection]) {
      const own = { ...input, reviewerId: OWNER };
      await expect(execute(own)).rejects.toMatchObject({ kind: 'conflict', code: 'own_shop' });
    }
    expect(review).not.toHaveBeenCalled();
  });

  it.each([undefined, { email: 'owner@example.com', active: false }])(
    'only rejects, silently, when the owner is %j',
    async (owner) => {
      find.mockResolvedValue(owner);
      await expect(execute()).rejects.toMatchObject({ code: 'owner_not_active' });
      expect(review).not.toHaveBeenCalled();
      await expect(execute(rejection)).resolves.toEqual({ shop, notified: true });
      expect(shopRejected).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['shop_not_found', 'not_found'],
    ['shop_not_pending', 'conflict'],
    ['shop_changed', 'conflict'],
  ] as const)('sends nothing when the outcome is %s', async (outcome, kind) => {
    review.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject({ kind, code: outcome });
    expect(shopApproved).not.toHaveBeenCalled();
  });

  it('succeeds when only the email fails', async () => {
    shopApproved.mockRejectedValue(new Error('SMTP delivery failed'));
    await expect(execute()).resolves.toEqual({ shop, notified: false });
  });
});

describe('ListShops', () => {
  const useCase = new ListShops(shops);
  const execute = (cursor?: string, status = 'pending') =>
    useCase.execute({ status, cursor }, signal);

  it('returns a cursor that continues behind the last shop, until the end', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ ...shop, slug: `shop-${i}` }));
    list.mockResolvedValue(many);
    const page = await execute();
    expect(list).toHaveBeenLastCalledWith('pending', undefined, 21, signal);
    expect(page.shops).toEqual(many.slice(0, 20));

    list.mockResolvedValue(many.slice(0, 20));
    const last = await execute(page.nextCursor!, 'rejected');
    const position = { id: SHOP, submittedAt: shop.submittedAt };
    expect(list).toHaveBeenLastCalledWith('rejected', position, 21, signal);
    expect(last.shops).toHaveLength(20);
    expect(last.nextCursor).toBeNull();
  });

  const encoded = (text: string) => Buffer.from(text).toString('base64url');
  it.each([
    ['an unknown status', undefined, 'closed', 'status'],
    ['an empty cursor', '', 'pending', 'cursor'],
    ['a cursor without an ID', encoded('2026-12-28T01:02:03.456Z'), 'pending', 'cursor'],
    ['a malformed ID', encoded('2026-12-28T01:02:03.456Z x'), 'pending', 'cursor'],
    ['an impossible date', encoded(`2026-13-28T01:02:03.456Z ${SHOP}`), 'pending', 'cursor'],
    ['a year PostgreSQL lacks', encoded(`0000-01-01T00:00:00.000Z ${SHOP}`), 'pending', 'cursor'],
    ['another spelling', encoded(`2026-12-28 ${SHOP}`), 'pending', 'cursor'],
    ['a padded cursor', `${encoded(`2026-12-28T01:02:03.456Z ${SHOP}`)}=`, 'pending', 'cursor'],
  ])('refuses %s', async (_name, cursor, status, field) => {
    await expect(execute(cursor, status)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(list).not.toHaveBeenCalled();
  });
});
