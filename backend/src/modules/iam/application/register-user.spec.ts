import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PasswordHasher, UserRepository } from '../domain/user.js';
import { RegisterUser } from './register-user.js';

const PASSWORD = '  a unique long passphrase  ';
const user = { id: 'id', email: 'buyer@example.com', status: 'pending', createdAt: new Date() };
const create = vi.fn<UserRepository['create']>();
const hash = vi.fn<PasswordHasher['hash']>();
const register = new RegisterUser({ create }, { hash });

beforeEach(() => {
  create.mockReset().mockResolvedValue(user);
  hash.mockReset().mockResolvedValue('encoded-hash');
});

describe('RegisterUser', () => {
  it('stores the canonical email and the hash of the exact password', async () => {
    await expect(register.execute(' Buyer@EXAMPLE.com ', PASSWORD)).resolves.toBe(user);
    expect(hash).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(create).toHaveBeenCalledExactlyOnceWith('buyer@example.com', 'encoded-hash');
  });

  it('validates before hashing', async () => {
    await expect(register.execute('bad', 'short')).rejects.toMatchObject({
      kind: 'validation',
      code: 'validation_failed',
      fields: { email: expect.any(String), password: expect.any(String) },
    });
    expect(hash).not.toHaveBeenCalled();
  });

  it('does not store a user when hashing fails', async () => {
    const failure = new Error('hashing failed');
    hash.mockRejectedValue(failure);
    await expect(register.execute(user.email, PASSWORD)).rejects.toBe(failure);
    expect(create).not.toHaveBeenCalled();
  });

  it('passes repository failures through', async () => {
    const failure = new Error('insert failed');
    create.mockRejectedValue(failure);
    await expect(register.execute(user.email, PASSWORD)).rejects.toBe(failure);
  });
});
