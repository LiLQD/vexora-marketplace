import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserRepository } from '../domain/user.js';
import { RegisterUser } from './register-user.js';

const user = {
  id: 'id',
  email: 'buyer@example.com',
  displayName: null,
  roles: [],
  status: 'pending',
  createdAt: new Date(),
};
const create = vi.fn<UserRepository['create']>();
const register = new RegisterUser({ create, findByEmail: vi.fn(), findById: vi.fn() });

beforeEach(() => {
  create.mockReset().mockResolvedValue(user);
});

describe('RegisterUser', () => {
  it('stores the canonical email', async () => {
    await expect(register.execute(' Buyer@EXAMPLE.com ')).resolves.toBe(user);
    expect(create).toHaveBeenCalledExactlyOnceWith('buyer@example.com');
  });

  it('refuses an invalid email before storing anything', async () => {
    await expect(register.execute('bad')).rejects.toMatchObject({
      kind: 'validation',
      code: 'validation_failed',
      fields: { email: expect.any(String) },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('passes repository failures through', async () => {
    const failure = new Error('insert failed');
    create.mockRejectedValue(failure);
    await expect(register.execute(user.email)).rejects.toBe(failure);
  });
});
