import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileRepository } from '../domain/display-name.js';
import { UpdateProfile } from './update-profile.js';

const user = {
  id: 'id',
  email: 'buyer@example.com',
  displayName: 'Buyer',
  roles: [],
  status: 'active',
  createdAt: new Date(),
};
const setDisplayName = vi.fn<ProfileRepository['setDisplayName']>();
const update = new UpdateProfile({ setDisplayName });
const { signal } = new AbortController();

beforeEach(() => {
  setDisplayName.mockReset().mockResolvedValue(user);
});

describe('UpdateProfile', () => {
  it.each([
    ['trims a name', '  Buyer One ', 'Buyer One'],
    ['clears an empty name', '', null],
    ['clears a blank name', ' \n ', null],
  ])('%s', async (_name, input, stored) => {
    await expect(update.execute('id', input, signal)).resolves.toBe(user);
    expect(setDisplayName).toHaveBeenCalledExactlyOnceWith('id', stored, signal);
  });

  it.each([
    ['a missing name', undefined],
    ['a long name', 'x'.repeat(51)],
  ])('refuses %s without storing anything', async (_name, input) => {
    await expect(update.execute('id', input, signal)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { display_name: expect.any(String) },
    });
    expect(setDisplayName).not.toHaveBeenCalled();
  });

  it('asks for a login when the account is no longer active', async () => {
    setDisplayName.mockResolvedValue(undefined);
    await expect(update.execute('id', 'Buyer', signal)).rejects.toMatchObject({
      kind: 'unauthenticated',
    });
  });
});
