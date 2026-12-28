import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailChangeMessages, EmailChangeRepository } from '../domain/email-change.js';
import type { PasswordHasher } from '../domain/password.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { UserRepository } from '../domain/user.js';
import { ConfirmEmailChange } from './confirm-email-change.js';
import { RequestEmailChange } from './request-email-change.js';

const PASSWORD = 'the current passphrase';
const NEW_EMAIL = 'new@example.com';
const user = {
  id: 'id',
  email: 'old@example.com',
  displayName: null,
  roles: [],
  status: 'active',
  createdAt: new Date(),
};
const findById = vi.fn<UserRepository['findById']>();
const verify = vi.fn<PasswordHasher['verify']>();
const reserve = vi.fn<EmailChangeRepository['reserve']>();
const finishDelivery = vi.fn<EmailChangeRepository['finishDelivery']>();
const confirm = vi.fn<EmailChangeRepository['confirm']>();
const sendEmailChange = vi.fn<EmailChangeMessages['sendEmailChange']>();
const emailChangeRequested = vi.fn<EmailChangeMessages['emailChangeRequested']>();
const emailChanged = vi.fn<EmailChangeMessages['emailChanged']>();
const changes = { reserve, finishDelivery, confirm };
const messages = { sendEmailChange, emailChangeRequested, emailChanged };
const session = newToken();
const { signal } = new AbortController();
const smtpFailure = new Error('SMTP delivery failed');

beforeEach(() => {
  findById.mockReset().mockResolvedValue({ user, passwordHash: 'hash' });
  verify.mockReset().mockResolvedValue(true);
  reserve.mockReset().mockResolvedValue('reserved');
  finishDelivery.mockReset().mockResolvedValue();
  confirm.mockReset().mockResolvedValue({
    user: { ...user, email: NEW_EMAIL },
    previousEmail: user.email,
  });
  sendEmailChange.mockReset().mockResolvedValue();
  emailChangeRequested.mockReset().mockResolvedValue();
  emailChanged.mockReset().mockResolvedValue();
});

describe('RequestEmailChange', () => {
  const users = { create: vi.fn(), findByEmail: vi.fn(), findById };
  const useCase = new RequestEmailChange(users, { hash: vi.fn(), verify }, changes, messages);
  const execute = (input: { newEmail?: string; currentPassword?: string } = {}) =>
    useCase.execute(
      {
        user,
        sessionSecret: session.token,
        newEmail: NEW_EMAIL,
        currentPassword: PASSWORD,
        ...input,
      },
      signal,
    );

  it('stores a digest, sends the token to the new address, and tells the current one', async () => {
    await expect(execute()).resolves.toEqual({ notified: true, recorded: true });
    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD, 'hash');
    expect(sendEmailChange).toHaveBeenCalledExactlyOnceWith(NEW_EMAIL, expect.any(String), signal);
    const digest = tokenDigest(sendEmailChange.mock.calls[0]![1]);
    expect(reserve).toHaveBeenCalledExactlyOnceWith(
      {
        userId: 'id',
        checkedHash: 'hash',
        currentSession: session.digest,
        newEmail: NEW_EMAIL,
        digest,
      },
      signal,
    );
    expect(finishDelivery).toHaveBeenCalledExactlyOnceWith(digest, true, expect.any(AbortSignal));
    expect(emailChangeRequested).toHaveBeenCalledExactlyOnceWith(
      user.email,
      expect.any(AbortSignal),
    );
  });

  it.each([
    ['an invalid email', { newEmail: 'bad' }, 'new_email'],
    ['the current email', { newEmail: user.email }, 'new_email'],
    ['a missing password', { currentPassword: '' }, 'current_password'],
  ])('refuses %s before checking the password', async (_name, input, field) => {
    await expect(execute(input)).rejects.toMatchObject({
      code: 'validation_failed',
      fields: { [field]: expect.any(String) },
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it('refuses a wrong password without reserving anything', async () => {
    verify.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({ code: 'incorrect_password' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it.each([
    ['session_ended', { kind: 'unauthenticated' }],
    ['email_taken', { kind: 'conflict', code: 'email_exists' }],
    ['cooldown', { kind: 'throttled', code: 'rate_limited' }],
  ] as const)('sends nothing when the outcome is %s', async (outcome, error) => {
    reserve.mockResolvedValue(outcome);
    await expect(execute()).rejects.toMatchObject(error);
    expect(sendEmailChange).not.toHaveBeenCalled();
    expect(emailChangeRequested).not.toHaveBeenCalled();
  });

  it('reports a failed delivery, frees the retry, and still tells the current address', async () => {
    sendEmailChange.mockRejectedValue(smtpFailure);
    await expect(execute()).rejects.toMatchObject({
      kind: 'unavailable',
      code: 'email_unavailable',
    });
    expect(finishDelivery).toHaveBeenCalledExactlyOnceWith(
      expect.any(Buffer),
      false,
      expect.any(AbortSignal),
    );
    expect(emailChangeRequested).toHaveBeenCalledOnce();
  });

  it('succeeds when only the notice or the bookkeeping fails', async () => {
    emailChangeRequested.mockRejectedValue(smtpFailure);
    await expect(execute()).resolves.toEqual({ notified: false, recorded: true });
    finishDelivery.mockRejectedValue(new Error('database down'));
    await expect(execute()).resolves.toEqual({ notified: false, recorded: false });
  });
});

describe('ConfirmEmailChange', () => {
  const useCase = new ConfirmEmailChange(changes, messages);
  const execute = (token: string) =>
    useCase.execute(
      { userId: 'id', sessionSecret: session.token, userAgent: 'Browser', token },
      signal,
    );

  it('replaces the session and tells the previous address', async () => {
    const { token, digest } = newToken();
    const { user: changed, secret, notified } = await execute(token);
    expect(changed.email).toBe(NEW_EMAIL);
    expect(notified).toBe(true);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      {
        userId: 'id',
        digest,
        currentSession: session.digest,
        newSession: tokenDigest(secret),
        userAgent: 'Browser',
      },
      signal,
    );
    expect(emailChanged).toHaveBeenCalledExactlyOnceWith(user.email, expect.any(AbortSignal));
  });

  it('refuses a malformed token without a lookup', async () => {
    await expect(execute('invalid')).rejects.toMatchObject({ code: 'invalid_email_change_token' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    ['session_ended', { kind: 'unauthenticated' }],
    ['invalid_token', { kind: 'validation', code: 'invalid_email_change_token' }],
    ['email_taken', { kind: 'conflict', code: 'email_exists' }],
  ] as const)('sends nothing when the outcome is %s', async (outcome, error) => {
    confirm.mockResolvedValue(outcome);
    await expect(execute(newToken().token)).rejects.toMatchObject(error);
    expect(emailChanged).not.toHaveBeenCalled();
  });

  it('succeeds when only the notice fails', async () => {
    emailChanged.mockRejectedValue(smtpFailure);
    await expect(execute(newToken().token)).resolves.toMatchObject({ notified: false });
  });
});
