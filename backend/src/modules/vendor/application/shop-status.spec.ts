import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveOwners, PublicShopRepository } from '../domain/public-shop.js';
import type { ReviewedShop, ShopOwners } from '../domain/shop-review.js';
import type { ShopStatusNotifier, ShopStatusRepository } from '../domain/shop-status.js';
import { ChangeShopStatus } from './change-shop-status.js';
import { OpenShops } from './open-shops.js';
import { ViewShop } from './view-shop.js';

const ADMIN = '11111111-2222-4333-8444-abcdefabcdef';
const OWNER = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const SHOP = 'aaaaaaaa-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const publicShop = {
  id: SHOP,
  name: 'Lúa Mới',
  slug: 'lua-moi',
  description: 'Handmade bags',
  approvedAt: new Date(),
};
const shop: ReviewedShop = {
  ...publicShop,
  ownerId: OWNER,
  status: 'suspended',
  rejectionReason: null,
  suspensionReason: 'Fake goods',
  version: 3,
  submittedAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
};
const findOwner = vi.fn<ShopStatusRepository['findOwner']>();
const changeStatus = vi.fn<ShopStatusRepository['changeStatus']>();
const findApproved = vi.fn<PublicShopRepository['findApproved']>();
const findManyApproved = vi.fn<PublicShopRepository['findManyApproved']>();
const among = vi.fn<ActiveOwners['among']>();
const find = vi.fn<ShopOwners['find']>();
const shopSuspended = vi.fn<ShopStatusNotifier['shopSuspended']>();
const shopRestored = vi.fn<ShopStatusNotifier['shopRestored']>();
const { signal } = new AbortController();
const owner = { email: 'owner@example.com', active: true };

beforeEach(() => {
  findOwner.mockReset().mockResolvedValue(OWNER);
  changeStatus.mockReset().mockResolvedValue(shop);
  findApproved.mockReset().mockResolvedValue({ ownerId: OWNER, shop: publicShop });
  findManyApproved.mockReset().mockResolvedValue([{ ownerId: OWNER, shop: publicShop }]);
  among.mockReset().mockResolvedValue(new Set([OWNER]));
  find.mockReset().mockResolvedValue(owner);
  shopSuspended.mockReset().mockResolvedValue();
  shopRestored.mockReset().mockResolvedValue();
});

describe('ChangeShopStatus', () => {
  const useCase = new ChangeShopStatus(
    { findOwner, changeStatus },
    { find },
    { shopSuspended, shopRestored },
  );
  const execute = (input = {}) =>
    useCase.execute(
      {
        actorId: ADMIN,
        shopId: SHOP.toUpperCase(),
        status: 'suspended',
        reason: ' Fake goods ',
        version: '',
        requestId: 'request',
        ...input,
      },
      signal,
    );
  const saved = { actorId: ADMIN, shopId: SHOP, reason: 'Fake goods', requestId: 'request' };
  const restore = { status: 'approved', version: '3' };

  it('suspends whatever the version, and tells the owner why', async () => {
    await expect(execute()).resolves.toEqual({ shop, notified: true });
    const change = { ...saved, status: 'suspended', version: null };
    expect(changeStatus).toHaveBeenCalledExactlyOnceWith(change, signal);
    const message = [owner.email, shop.name, 'Fake goods', expect.any(AbortSignal)];
    expect(shopSuspended).toHaveBeenCalledExactlyOnceWith(...message);
    expect(shopRestored).not.toHaveBeenCalled();
  });

  it('restores the version that was read, and tells the owner', async () => {
    await expect(execute(restore)).resolves.toEqual({ shop, notified: true });
    expect(changeStatus).toHaveBeenCalledExactlyOnceWith({ ...saved, ...restore }, signal);
    expect(shopRestored).toHaveBeenCalledExactlyOnceWith(
      owner.email,
      shop.name,
      expect.any(AbortSignal),
    );
    expect(shopSuspended).not.toHaveBeenCalled();
  });

  it.each([
    ['a status it cannot set', { status: 'rejected' }, 'status'],
    ['a blank reason', { reason: ' ' }, 'reason'],
    ['a long reason', { reason: 'x'.repeat(501) }, 'reason'],
    ['a control character', { reason: 'a\0b' }, 'reason'],
    ['a restoration without a version', { status: 'approved' }, 'version'],
    ['a suspension with a version', { version: '3' }, 'version'],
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
    await expect(execute({ actorId: OWNER })).rejects.toMatchObject({ code: 'own_shop' });
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['shop_not_found', 'not_found'],
    ['shop_not_approved', 'conflict'],
    ['shop_not_suspended', 'conflict'],
    ['shop_changed', 'conflict'],
  ] as const)('sends nothing when the outcome is %s', async (outcome, kind) => {
    changeStatus.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject({ kind, code: outcome });
    expect(find).not.toHaveBeenCalled();
  });

  it('succeeds without a message when the owner is not active or cannot be reached', async () => {
    find.mockResolvedValueOnce({ ...owner, active: false }).mockResolvedValueOnce(undefined);
    await expect(execute()).resolves.toEqual({ shop, notified: true });
    await expect(execute()).resolves.toEqual({ shop, notified: true });
    expect(shopSuspended).not.toHaveBeenCalled();
    find.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(execute()).resolves.toEqual({ shop, notified: false });
    shopSuspended.mockRejectedValue(new Error('SMTP delivery failed'));
    await expect(execute()).resolves.toEqual({ shop, notified: false });
  });
});

const openShops = new OpenShops({ findApproved, findManyApproved }, { among });

describe('ViewShop', () => {
  const useCase = new ViewShop(openShops);
  const missing = { kind: 'not_found', code: 'shop_not_found', message: 'Shop not found' };

  it('shows an approved shop of an active owner', async () => {
    await expect(useCase.execute('lua-moi', signal)).resolves.toBe(publicShop);
    expect(findApproved).toHaveBeenCalledExactlyOnceWith('lua-moi', signal);
    expect(among).toHaveBeenCalledExactlyOnceWith([OWNER], signal);
  });

  it('hides everything else in the same way', async () => {
    for (const slug of ['Lua-Moi', 'a\0b', 'x', 'admin']) {
      await expect(useCase.execute(slug, signal)).rejects.toMatchObject(missing);
    }
    expect(findApproved).not.toHaveBeenCalled();
    findApproved.mockResolvedValueOnce(undefined);
    await expect(useCase.execute('lua-moi', signal)).rejects.toMatchObject(missing);
    among.mockResolvedValueOnce(new Set());
    await expect(useCase.execute('lua-moi', signal)).rejects.toMatchObject(missing);
  });

  it('shows nothing when the owner cannot be checked', async () => {
    among.mockRejectedValue(new Error('down'));
    await expect(useCase.execute('lua-moi', signal)).rejects.toThrow('down');
  });
});

describe('OpenShops', () => {
  const OTHER = 'bbbbbbbb-5d0f-4c57-9b1c-0a7d6a1f2b3c';

  it('returns approved shops of active owners by their IDs', async () => {
    const other = { ownerId: 'closed', shop: { ...publicShop, id: OTHER } };
    findManyApproved.mockResolvedValue([other, { ownerId: OWNER, shop: publicShop }]);
    const found = await openShops.findMany([SHOP, OTHER], signal);
    expect([...found]).toEqual([[SHOP, publicShop]]);
    expect(findManyApproved).toHaveBeenCalledExactlyOnceWith([SHOP, OTHER], signal);
    expect(among).toHaveBeenCalledExactlyOnceWith(['closed', OWNER], signal);
  });

  it('asks nothing about no shops', async () => {
    expect((await openShops.findMany([], signal)).size).toBe(0);
    expect(findManyApproved).not.toHaveBeenCalled();
  });
});
