import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PasswordHasher } from '../domain/password.js';
import type {
  PasswordChangeNotifier,
  PasswordChangeRepository,
} from '../domain/password-change.js';
import type { PasswordResetRepository } from '../domain/password-reset.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { UserRepository } from '../domain/user.js';
import { ChangePassword } from './change-password.js';
import { ConfirmPasswordReset } from './confirm-password-reset.js';

const CURRENT = 'the current passphrase';
const NEXT = '  a unique new passphrase  ';
const user = {
  id: 'id',
  email: 'buyer@example.com',
  displayName: null,
  roles: [],
  status: 'active',
  createdAt: new Date(),
};
const findById = vi.fn<UserRepository['findById']>();
const hash = vi.fn<PasswordHasher['hash']>();
const verify = vi.fn<PasswordHasher['verify']>();
const change = vi.fn<PasswordChangeRepository['change']>();
const isUsable = vi.fn<PasswordResetRepository['isUsable']>();
const confirm = vi.fn<PasswordResetRepository['confirm']>();
const passwordChanged = vi.fn<PasswordChangeNotifier['passwordChanged']>();
const { signal } = new AbortController();

beforeEach(() => {
  findById.mockReset().mockResolvedValue({ user, passwordHash: 'old-hash' });
  hash.mockReset().mockResolvedValue('new-hash');
  verify.mockReset().mockResolvedValue(true);
  change.mockReset().mockResolvedValue(true);
  isUsable.mockReset().mockResolvedValue(true);
  confirm.mockReset().mockResolvedValue(user.email);
  passwordChanged.mockReset().mockResolvedValue();
});

describe('ChangePassword', () => {
  const useCase = new ChangePassword(
    { create: vi.fn(), findByEmail: vi.fn(), findById },
    { hash, verify },
    { change },
    { passwordChanged },
  );
  const session = newToken();
  const execute = (input: { currentPassword?: string; newPassword?: string } = {}) =>
    useCase.execute(
      {
        user,
        sessionSecret: session.token,
        userAgent: 'Browser',
        currentPassword: CURRENT,
        newPassword: NEXT,
        ...input,
      },
      signal,
    );

  it('replaces the hash it checked and the session, then notifies', async () => {
    const { secret, notified } = await execute();
    expect(verify).toHaveBeenCalledExactlyOnceWith(CURRENT, 'old-hash');
    expect(hash).toHaveBeenCalledExactlyOnceWith(NEXT);
    expect(change).toHaveBeenCalledExactlyOnceWith(
      {
        userId: 'id',
        checkedHash: 'old-hash',
        newHash: 'new-hash',
        currentSession: session.digest,
        newSession: tokenDigest(secret),
        userAgent: 'Browser',
      },
      signal,
    );
    expect(secret).not.toBe(session.token);
    expect(notified).toBe(true);
    expect(passwordChanged).toHaveBeenCalledExactlyOnceWith(user.email, expect.any(AbortSignal));
  });

  it.each([
    ['a missing current password', { currentPassword: '' }, 'current_password'],
    ['a weak new password', { newPassword: 'short' }, 'new_password'],
    ['the same password', { newPassword: CURRENT }, 'new_password'],
  ])('refuses %s before hashing', async (_name, input, field) => {
    await expect(execute(input)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(verify).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it('refuses a wrong current password without changing anything', async () => {
    verify.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({
      code: 'incorrect_password',
      fields: { current_password: expect.any(String) },
    });
    expect(hash).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(passwordChanged).not.toHaveBeenCalled();
  });

  it('asks for a login when the session or password changed meanwhile', async () => {
    change.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({ kind: 'unauthenticated' });
    expect(passwordChanged).not.toHaveBeenCalled();
  });

  it('succeeds when only the notification fails', async () => {
    passwordChanged.mockRejectedValue(new Error('SMTP delivery failed'));
    await expect(execute()).resolves.toMatchObject({ notified: false });
  });
});

describe('ConfirmPasswordReset', () => {
  const resets = { reserve: vi.fn(), finishDelivery: vi.fn(), isUsable, confirm };
  const useCase = new ConfirmPasswordReset(resets, { hash, verify }, { passwordChanged });
  const invalidToken = { kind: 'validation', code: 'invalid_reset_token' };

  it('confirms with the hash of the exact password, then notifies', async () => {
    const { token, digest } = newToken();
    await expect(useCase.execute(token, NEXT, signal)).resolves.toEqual({
      email: user.email,
      notified: true,
    });
    expect(hash).toHaveBeenCalledExactlyOnceWith(NEXT);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(digest, 'new-hash', signal);
    expect(passwordChanged).toHaveBeenCalledExactlyOnceWith(user.email, expect.any(AbortSignal));
  });

  it('refuses a weak password without a lookup', async () => {
    await expect(useCase.execute(newToken().token, 'short', signal)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { password: expect.any(String) },
    });
    expect(isUsable).not.toHaveBeenCalled();
  });

  it('never hashes for a malformed or unusable token', async () => {
    await expect(useCase.execute('invalid', NEXT, signal)).rejects.toMatchObject(invalidToken);
    expect(isUsable).not.toHaveBeenCalled();
    isUsable.mockResolvedValue(false);
    const attempt = useCase.execute(newToken().token, NEXT, signal);
    await expect(attempt).rejects.toMatchObject(invalidToken);
    expect(hash).not.toHaveBeenCalled();
  });

  it('gives the same error when the token is taken while hashing', async () => {
    confirm.mockResolvedValue(undefined);
    const attempt = useCase.execute(newToken().token, NEXT, signal);
    await expect(attempt).rejects.toMatchObject(invalidToken);
    expect(passwordChanged).not.toHaveBeenCalled();
  });

  it('succeeds when only the notification fails', async () => {
    passwordChanged.mockRejectedValue(new Error('SMTP delivery failed'));
    const attempt = useCase.execute(newToken().token, NEXT, signal);
    await expect(attempt).resolves.toMatchObject({ notified: false });
  });
});
