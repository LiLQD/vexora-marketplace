import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changesFixedIdentity, type ShopRepository, type ShopStatus } from '../domain/shop.js';
import { ManageOwnShop } from './manage-own-shop.js';

const OWNER = '11111111-2222-4333-8444-abcdefabcdef';
const details = { name: 'Lúa Mới', slug: 'lua-moi', description: 'Handmade bags' };
const shop = {
  ...details,
  id: '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c',
  status: 'pending' as const,
  rejectionReason: null,
  suspensionReason: null,
  approvedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const create = vi.fn<ShopRepository['create']>();
const findByOwner = vi.fn<ShopRepository['findByOwner']>();
const update = vi.fn<ShopRepository['update']>();
const shops = new ManageOwnShop({ create, findByOwner, update });
const { signal } = new AbortController();

beforeEach(() => {
  create.mockReset().mockResolvedValue(shop);
  findByOwner.mockReset().mockResolvedValue(shop);
  update.mockReset().mockResolvedValue(shop);
});

const refusal = (field: string) => ({
  code: 'validation_failed',
  fields: { [field]: expect.any(String) },
});

describe('applying and updating', () => {
  it.each([
    ['a blank name', { name: ' \n ' }, 'name'],
    ['a long name', { name: 'x'.repeat(51) }, 'name'],
    ['a line break in the name', { name: 'a\nb' }, 'name'],
    ['reversed text in the name', { name: 'a\u202eb' }, 'name'],
    ['an empty slug', { slug: '' }, 'slug'],
    ['a short slug', { slug: 'ab' }, 'slug'],
    ['a long slug', { slug: 'x'.repeat(51) }, 'slug'],
    ['a slug in capitals', { slug: 'Lua-Moi' }, 'slug'],
    ['a slug with spaces around it', { slug: ' lua-moi' }, 'slug'],
    ['a slug with a line break', { slug: 'lua-moi\n' }, 'slug'],
    ['a slug outside ASCII', { slug: 'lúa-mới' }, 'slug'],
    ['a double hyphen', { slug: 'lua--moi' }, 'slug'],
    ['a hyphen at the edge', { slug: 'lua-' }, 'slug'],
    ['a reserved slug', { slug: 'admin' }, 'slug'],
    ['a blank description', { description: ' ' }, 'description'],
    ['a long description', { description: 'x'.repeat(501) }, 'description'],
    ['a control character in the description', { description: 'a\0b' }, 'description'],
  ])('refuse %s', async (_name, input, field) => {
    await expect(shops.apply(OWNER, { ...details, ...input }, signal)).rejects.toMatchObject(
      refusal(field),
    );
    await expect(shops.update(OWNER, input, signal)).rejects.toMatchObject(refusal(field));
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: ` ${'🔑'.repeat(50)} ` }, { name: '🔑'.repeat(50) }],
    [{ slug: 'a-1' }, { slug: 'a-1' }],
    [{ slug: 'x'.repeat(50) }, { slug: 'x'.repeat(50) }],
    [{ description: '\r\nBags.\r\n\r\nHats.\n' }, { description: 'Bags.\n\nHats.' }],
    [{ description: '🔑'.repeat(500) }, { description: '🔑'.repeat(500) }],
  ])('accept %j', async (input, saved) => {
    await expect(shops.apply(OWNER, { ...details, ...input }, signal)).resolves.toBe(shop);
    expect(create).toHaveBeenCalledExactlyOnceWith(OWNER, { ...details, ...saved }, signal);
    await expect(shops.update(OWNER, input, signal)).resolves.toBe(shop);
    expect(update).toHaveBeenCalledExactlyOnceWith(OWNER, saved, signal);
  });
});

it('needs every field to apply, and at least one to update', async () => {
  await expect(shops.apply(OWNER, {}, signal)).rejects.toMatchObject({
    fields: { name: 'is required', slug: 'is required', description: 'is required' },
  });
  await expect(shops.update(OWNER, {}, signal)).rejects.toMatchObject({
    kind: 'validation',
    code: 'validation_failed',
  });
  expect(update).not.toHaveBeenCalled();
});

it('explains conflicts and a missing shop', async () => {
  create.mockResolvedValueOnce('shop_exists').mockResolvedValueOnce('slug_taken');
  for (const code of ['shop_exists', 'slug_taken']) {
    await expect(shops.apply(OWNER, details, signal)).rejects.toMatchObject({
      kind: 'conflict',
      code,
    });
  }
  const missing = { kind: 'not_found', code: 'shop_not_found' };
  update.mockResolvedValueOnce('shop_identity_fixed');
  await expect(shops.update(OWNER, details, signal)).rejects.toMatchObject({
    kind: 'conflict',
    code: 'shop_identity_fixed',
  });
  update.mockResolvedValueOnce('slug_taken').mockResolvedValueOnce('shop_not_found');
  await expect(shops.update(OWNER, details, signal)).rejects.toMatchObject({ code: 'slug_taken' });
  await expect(shops.update(OWNER, details, signal)).rejects.toMatchObject(missing);
  await expect(shops.find(OWNER, signal)).resolves.toBe(shop);
  findByOwner.mockResolvedValue(undefined);
  await expect(shops.find(OWNER, signal)).rejects.toMatchObject(missing);
});

it.each<[ShopStatus, object, boolean]>([
  ['pending', { name: 'Other', slug: 'other' }, false],
  ['rejected', { name: 'Other', slug: 'other' }, false],
  ['approved', { name: 'Other' }, true],
  ['approved', { slug: 'other' }, true],
  ['suspended', { name: 'Other' }, true],
  ['suspended', { slug: 'other' }, true],
  ['approved', { description: 'Hats' }, false],
  ['approved', details, false],
])('says whether a shop that is %s refuses %j', (status, changes, refused) => {
  expect(changesFixedIdentity({ ...shop, status }, changes)).toBe(refused);
});
