import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PasswordHasher } from '../domain/password.js';
import type { RoleRepository } from '../domain/role.js';
import { newToken } from '../domain/token.js';
import type { UserRepository } from '../domain/user.js';
import { ChangeRoles } from './change-roles.js';
import { GrantFirstAdmin } from './grant-first-admin.js';

const TARGET = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const actor = {
  id: 'actor',
  email: 'admin@example.com',
  displayName: null,
  status: 'active',
  roles: ['admin' as const],
  createdAt: new Date(),
};
const findById = vi.fn<UserRepository['findById']>();
const verify = vi.fn<PasswordHasher['verify']>();
const change = vi.fn<RoleRepository['change']>();
const grantFirstAdmin = vi.fn<RoleRepository['grantFirstAdmin']>();
const session = newToken();
const { signal } = new AbortController();

beforeEach(() => {
  findById.mockReset().mockResolvedValue({ user: actor, passwordHash: 'hash' });
  verify.mockReset().mockResolvedValue(true);
  change.mockReset().mockResolvedValue('done');
  grantFirstAdmin.mockReset().mockResolvedValue('done');
});

describe('ChangeRoles', () => {
  const users = { create: vi.fn(), findByEmail: vi.fn(), findById };
  const useCase = new ChangeRoles(
    users,
    { hash: vi.fn(), verify },
    { change, grantFirstAdmin: vi.fn() },
  );
  const execute = (
    input: { roles?: string[] | undefined; currentPassword?: string; targetId?: string } = {},
  ) =>
    useCase.execute(
      {
        actor,
        sessionSecret: session.token,
        currentPassword: 'the current passphrase',
        targetId: TARGET,
        roles: ['admin'],
        requestId: 'request',
        ...input,
      },
      signal,
    );

  it.each([
    ['one role', ['admin'], ['admin']],
    ['a repeated role', ['admin', 'admin'], ['admin']],
    ['no roles', [], []],
  ])('sets %s with the password it checked', async (_name, roles, stored) => {
    await expect(execute({ roles })).resolves.toEqual(stored);
    expect(verify).toHaveBeenCalledExactlyOnceWith('the current passphrase', 'hash');
    expect(change).toHaveBeenCalledExactlyOnceWith(
      {
        actorId: 'actor',
        checkedHash: 'hash',
        currentSession: session.digest,
        targetId: TARGET,
        roles: stored,
        requestId: 'request',
      },
      signal,
    );
  });

  it.each([
    ['missing roles', { roles: undefined }, 'roles'],
    ['an unknown role', { roles: ['admin', 'owner'] }, 'roles'],
    ['another spelling', { roles: ['Admin'] }, 'roles'],
    ['a missing password', { currentPassword: '' }, 'current_password'],
  ])('refuses %s before checking the password', async (_name, input, field) => {
    await expect(execute(input)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it('changes nothing after a wrong password or for a malformed ID', async () => {
    await expect(execute({ targetId: 'x' })).rejects.toMatchObject({ code: 'user_not_found' });
    verify.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({ code: 'incorrect_password' });
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ['session_ended', { kind: 'unauthenticated' }],
    ['not_admin', { kind: 'forbidden', code: 'admin_required' }],
    ['user_not_found', { kind: 'not_found', code: 'user_not_found' }],
    ['user_not_verified', { kind: 'conflict', code: 'user_not_verified' }],
    ['user_not_active', { kind: 'conflict', code: 'user_not_active' }],
    ['last_admin', { kind: 'conflict', code: 'last_admin' }],
  ] as const)('reports %s', async (outcome, error) => {
    change.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject(error);
  });
});

describe('GrantFirstAdmin', () => {
  const useCase = new GrantFirstAdmin({ change: vi.fn(), grantFirstAdmin });

  it('uses the canonical email', async () => {
    await useCase.execute(' Admin@EXAMPLE.com ', signal);
    expect(grantFirstAdmin).toHaveBeenCalledExactlyOnceWith('admin@example.com', signal);
  });

  it('refuses an invalid email without a query', async () => {
    await expect(useCase.execute('', signal)).rejects.toMatchObject({ code: 'validation_failed' });
    expect(grantFirstAdmin).not.toHaveBeenCalled();
  });

  it.each(['admin_exists', 'user_not_found', 'user_not_verified', 'user_not_active'] as const)(
    'reports %s',
    async (code) => {
      grantFirstAdmin.mockResolvedValue(code);
      await expect(useCase.execute('a@example.com', signal)).rejects.toMatchObject({ code });
    },
  );
});
