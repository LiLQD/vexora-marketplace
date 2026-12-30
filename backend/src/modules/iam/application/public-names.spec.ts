import { expect, it, vi } from 'vitest';
import type { PublicNameRepository } from '../domain/display-name.js';
import { PublicNames } from './public-names.js';

it('returns names by user, and asks nothing for nobody', async () => {
  const findNames = vi.fn<PublicNameRepository['findNames']>();
  findNames.mockResolvedValue([{ id: 'a', name: 'An' }]);
  const names = new PublicNames({ findNames });
  const { signal } = new AbortController();
  await expect(names.findMany([], signal)).resolves.toEqual(new Map());
  expect(findNames).not.toHaveBeenCalled();
  await expect(names.findMany(['a', 'b'], signal)).resolves.toEqual(new Map([['a', 'An']]));
  expect(findNames).toHaveBeenCalledExactlyOnceWith(['a', 'b'], signal);
});
