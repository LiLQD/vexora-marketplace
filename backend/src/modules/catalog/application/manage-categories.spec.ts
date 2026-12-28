import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryRepository } from '../domain/category.js';
import { ManageCategories } from './manage-categories.js';

const ID = 'cccccccc-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const category = { id: ID, name: 'Túi', slug: 'bags' };
const list = vi.fn<CategoryRepository['list']>();
const create = vi.fn<CategoryRepository['create']>();
const rename = vi.fn<CategoryRepository['rename']>();
const remove = vi.fn<CategoryRepository['delete']>();
const categories = new ManageCategories({ list, create, rename, delete: remove });
const { signal } = new AbortController();
const missing = { kind: 'not_found', code: 'category_not_found' };

beforeEach(() => {
  create.mockReset().mockResolvedValue(category);
  rename.mockReset().mockResolvedValue(category);
  remove.mockReset().mockResolvedValue('deleted');
});

describe('names', () => {
  it.each([
    ['blank', ' '],
    ['too long', 'x'.repeat(61)],
    ['on two lines', 'a\nb'],
  ])('are refused when %s', async (_name, name) => {
    const refusal = { code: 'validation_failed', fields: { name: expect.any(String) } };
    const creating = categories.create({ name, slug: 'bags' }, signal);
    await expect(creating).rejects.toMatchObject(refusal);
    await expect(categories.rename(ID, name, signal)).rejects.toMatchObject(refusal);
    expect(create).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });

  it.each([
    ['trimmed', '  Bags ', 'Bags'],
    ['stored in one Unicode form', 'Tu\u0301i', 'T\u00fai'],
    ['accepted with 60 characters', '🔑'.repeat(60), '🔑'.repeat(60)],
  ])('are %s', async (_name, name, saved) => {
    await expect(categories.create({ name, slug: 'bags' }, signal)).resolves.toBe(category);
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: saved, slug: 'bags' }, signal);
    await expect(categories.rename(ID, name, signal)).resolves.toBe(category);
    expect(rename).toHaveBeenCalledExactlyOnceWith(ID, saved, signal);
  });
});

it.each(['', 'ab', 'x'.repeat(51), 'Bags', 'two--hyphens', '-bags', 'túi'])(
  'refuses the slug %j',
  async (slug) => {
    await expect(categories.create({ name: 'Bags', slug }, signal)).rejects.toMatchObject({
      fields: { slug: expect.any(String) },
    });
    expect(create).not.toHaveBeenCalled();
  },
);

it('explains conflicts', async () => {
  for (const code of ['name_taken', 'slug_taken'] as const) {
    create.mockResolvedValue(code);
    const creating = categories.create({ name: 'Bags', slug: 'bags' }, signal);
    await expect(creating).rejects.toMatchObject({ kind: 'conflict', code });
  }
  rename.mockResolvedValue('name_taken');
  await expect(categories.rename(ID, 'Bags', signal)).rejects.toMatchObject({ code: 'name_taken' });
  remove.mockResolvedValue('category_in_use');
  await expect(categories.delete(ID, signal)).rejects.toMatchObject({
    kind: 'conflict',
    code: 'category_in_use',
  });
});

it('deletes, and reports unknown categories', async () => {
  await expect(categories.delete(ID, signal)).resolves.toBeUndefined();
  rename.mockResolvedValue(undefined);
  remove.mockResolvedValue('category_not_found');
  for (const id of [ID, 'x']) {
    await expect(categories.rename(id, 'Bags', signal)).rejects.toMatchObject(missing);
    await expect(categories.delete(id, signal)).rejects.toMatchObject(missing);
  }
  expect(rename).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(2);
});
