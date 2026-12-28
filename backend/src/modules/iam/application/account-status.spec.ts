import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountStatusNotifier, AccountStatusRepository } from '../domain/account-status.js';
import type { PasswordHasher } from '../domain/password.js';
import { newToken } from '../domain/token.js';
import type { UserRepository } from '../domain/user.js';
import { ChangeAccountStatus } from './change-account-status.js';
import { DeactivateAccount } from './deactivate-account.js';

const PASSWORD = 'the current passphrase';
const ACTOR = '11111111-2222-4333-8444-abcdefabcdef';
const TARGET = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const user = {
  id: ACTOR,
  email: 'admin@example.com',
  displayName: null,
  roles: ['admin' as const],
  status: 'active',
  createdAt: new Date(),
};
const findById = vi.fn<UserRepository['findById']>();
const verify = vi.fn<PasswordHasher['verify']>();
const deactivate = vi.fn<AccountStatusRepository['deactivate']>();
const change = vi.fn<AccountStatusRepository['change']>();
const accountDeactivated = vi.fn<AccountStatusNotifier['accountDeactivated']>();
const accountSuspended = vi.fn<AccountStatusNotifier['accountSuspended']>();
const accountRestored = vi.fn<AccountStatusNotifier['accountRestored']>();
const users = { create: vi.fn(), findByEmail: vi.fn(), findById };
const passwords = { hash: vi.fn(), verify };
const notifier = { accountDeactivated, accountSuspended, accountRestored };
const session = newToken();
const { signal } = new AbortController();
const caller = { checkedHash: 'hash', currentSession: session.digest, requestId: 'request' };

beforeEach(() => {
  findById.mockReset().mockResolvedValue({ user, passwordHash: 'hash' });
  verify.mockReset().mockResolvedValue(true);
  deactivate.mockReset().mockResolvedValue('done');
  change.mockReset().mockResolvedValue({ email: 'target@example.com', changed: true });
  for (const send of Object.values(notifier)) send.mockReset().mockResolvedValue();
});

describe('DeactivateAccount', () => {
  const useCase = new DeactivateAccount(users, passwords, { deactivate, change }, notifier);
  const execute = (currentPassword = PASSWORD) =>
    useCase.execute(
      { user, sessionSecret: session.token, currentPassword, requestId: 'request' },
      signal,
    );

  it('deactivates with the password it checked, then notifies', async () => {
    await expect(execute()).resolves.toEqual({ notified: true });
    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD, 'hash');
    expect(deactivate).toHaveBeenCalledExactlyOnceWith({ ...caller, userId: ACTOR }, signal);
    expect(accountDeactivated).toHaveBeenCalledExactlyOnceWith(user.email, expect.any(AbortSignal));
  });

  it('changes nothing without the right password', async () => {
    await expect(execute('')).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { current_password: expect.any(String) },
    });
    expect(verify).not.toHaveBeenCalled();
    verify.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({ code: 'incorrect_password' });
    expect(deactivate).not.toHaveBeenCalled();
  });

  it.each([
    ['session_ended', { kind: 'unauthenticated' }],
    ['last_admin', { kind: 'conflict', code: 'last_admin' }],
  ] as const)('sends nothing when the outcome is %s', async (outcome, error) => {
    deactivate.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject(error);
    expect(accountDeactivated).not.toHaveBeenCalled();
  });

  it('succeeds when only the notice fails', async () => {
    accountDeactivated.mockRejectedValue(new Error('SMTP delivery failed'));
    await expect(execute()).resolves.toEqual({ notified: false });
  });
});

describe('ChangeAccountStatus', () => {
  const useCase = new ChangeAccountStatus(users, passwords, { deactivate, change }, notifier);
  const execute = (input = {}) =>
    useCase.execute(
      {
        actor: user,
        sessionSecret: session.token,
        currentPassword: PASSWORD,
        targetId: TARGET.toUpperCase(),
        status: 'suspended',
        reason: ' Fraud ',
        requestId: 'request',
        ...input,
      },
      signal,
    );

  it.each([
    ['suspended', accountSuspended, accountRestored],
    ['active', accountRestored, accountSuspended],
  ] as const)('sets %s and sends the matching notice', async (status, sent, unsent) => {
    await expect(execute({ status })).resolves.toEqual({ status, notified: true });
    expect(change).toHaveBeenCalledExactlyOnceWith(
      { ...caller, actorId: ACTOR, targetId: TARGET, status, reason: 'Fraud' },
      signal,
    );
    expect(sent).toHaveBeenCalledExactlyOnceWith('target@example.com', expect.any(AbortSignal));
    expect(unsent).not.toHaveBeenCalled();
  });

  it('sends no notice when nothing changed', async () => {
    change.mockResolvedValue({ email: 'target@example.com', changed: false });
    await expect(execute()).resolves.toEqual({ status: 'suspended', notified: true });
    expect(accountSuspended).not.toHaveBeenCalled();
  });

  it.each([
    ['a status only the owner can choose', { status: 'deactivated' }, 'status'],
    ['a missing status', { status: '' }, 'status'],
    ['a blank reason', { reason: ' ' }, 'reason'],
    ['a long reason', { reason: 'x'.repeat(201) }, 'reason'],
    ['a reason that JSONB cannot hold', { reason: 'a\0b' }, 'reason'],
    ['a missing password', { currentPassword: '' }, 'current_password'],
  ])('refuses %s before checking the password', async (_name, input, field) => {
    await expect(execute(input)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it("refuses the admin's own account and malformed IDs", async () => {
    await expect(execute({ targetId: ACTOR.toUpperCase() })).rejects.toMatchObject({
      code: 'own_account',
    });
    await expect(execute({ targetId: 'x' })).rejects.toMatchObject({ code: 'user_not_found' });
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ['session_ended', { kind: 'unauthenticated' }],
    ['not_admin', { kind: 'forbidden', code: 'admin_required' }],
    ['user_not_found', { kind: 'not_found', code: 'user_not_found' }],
    ['user_not_verified', { kind: 'conflict', code: 'user_not_verified' }],
  ] as const)('sends nothing when the outcome is %s', async (outcome, error) => {
    change.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject(error);
    expect(accountSuspended).not.toHaveBeenCalled();
  });
});
