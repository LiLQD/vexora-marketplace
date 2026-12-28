import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailTokenSender } from '../domain/email-token.js';
import type { PasswordHasher } from '../domain/password.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { VerificationRepository } from '../domain/verification.js';
import { ConfirmVerification } from './confirm-verification.js';
import { RequestVerification } from './request-email-token.js';

const reserve = vi.fn<VerificationRepository['reserve']>();
const finishDelivery = vi.fn<VerificationRepository['finishDelivery']>();
const isUsable = vi.fn<VerificationRepository['isUsable']>();
const confirm = vi.fn<VerificationRepository['confirm']>();
const hash = vi.fn<PasswordHasher['hash']>();
const verify = vi.fn<PasswordHasher['verify']>();
const send = vi.fn<EmailTokenSender['send']>();
const verifications = { reserve, finishDelivery, isUsable, confirm };
const { signal } = new AbortController();
const secret = new Error('echoed secret-token SMTP-password');

beforeEach(() => {
  reserve.mockReset().mockResolvedValue(true);
  finishDelivery.mockReset().mockResolvedValue();
  isUsable.mockReset().mockResolvedValue(true);
  confirm.mockReset().mockResolvedValue(true);
  hash.mockReset().mockResolvedValue('encoded-hash');
  send.mockReset().mockResolvedValue();
});

describe('RequestVerification', () => {
  const request = new RequestVerification(verifications, { send });
  const execute = (given = signal) => request.execute('buyer@example.com', given);

  it('sends the token whose digest it reserved, then records the delivery', async () => {
    await execute();
    const [email, digest] = reserve.mock.calls[0]!;
    const token = send.mock.calls[0]![1];
    expect(email).toBe('buyer@example.com');
    expect(tokenDigest(token)).toEqual(digest);
    expect(send).toHaveBeenCalledExactlyOnceWith('buyer@example.com', token, signal);
    expect(finishDelivery).toHaveBeenCalledExactlyOnceWith(digest, true, expect.any(AbortSignal));
  });

  it('sends nothing when the account is not eligible', async () => {
    reserve.mockResolvedValue(false);
    await execute();
    expect(send).not.toHaveBeenCalled();
    expect(finishDelivery).not.toHaveBeenCalled();
  });

  it.each([
    ['reserve', () => reserve.mockRejectedValue(secret)],
    ['delivery', () => send.mockRejectedValue(secret)],
    ['finish', () => finishDelivery.mockRejectedValue(secret)],
    [
      'delivery_and_finish',
      () => {
        send.mockRejectedValue(secret);
        finishDelivery.mockRejectedValue(secret);
      },
    ],
  ])('reports only the stage of a %s failure', async (stage, fail) => {
    fail();
    const error = await execute().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ name: 'EmailTokenFailure', stage });
    expect((error as Error).cause).toBeUndefined();
    expect((error as Error).message).not.toContain('secret');
  });

  it('records a failed delivery after the request has run out of time', async () => {
    const controller = new AbortController();
    send.mockImplementation(async () => {
      controller.abort();
      throw secret;
    });
    await expect(execute(controller.signal)).rejects.toMatchObject({ stage: 'delivery' });
    const [, sent, bookkeeping] = finishDelivery.mock.calls[0]!;
    expect(sent).toBe(false);
    expect(bookkeeping.aborted).toBe(false);
  });
});

describe('ConfirmVerification', () => {
  const PASSWORD = '  a unique long passphrase  ';
  const useCase = new ConfirmVerification(verifications, { hash, verify });
  const execute = (token: string, password = PASSWORD) => useCase.execute(token, password, signal);
  const invalidToken = { kind: 'validation', code: 'invalid_verification_token' };

  it('confirms with the hash of the exact password', async () => {
    const { token, digest } = newToken();
    await execute(token);
    expect(isUsable).toHaveBeenCalledExactlyOnceWith(digest, signal);
    expect(hash).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(digest, 'encoded-hash', signal);
  });

  it.each(['short', 'passwordpassword'])(
    'refuses the password %j without a lookup',
    async (bad) => {
      await expect(execute(newToken().token, bad)).rejects.toMatchObject({
        code: 'validation_failed',
        fields: { password: expect.any(String) },
      });
      expect(isUsable).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it('never hashes for a malformed or unusable token', async () => {
    await expect(execute('invalid')).rejects.toMatchObject(invalidToken);
    expect(isUsable).not.toHaveBeenCalled();
    isUsable.mockResolvedValue(false);
    await expect(execute(newToken().token)).rejects.toMatchObject(invalidToken);
    expect(hash).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('gives the same error when the token is taken while hashing', async () => {
    confirm.mockResolvedValue(false);
    await expect(execute(newToken().token)).rejects.toMatchObject(invalidToken);
  });

  it('leaves the token unused when hashing fails', async () => {
    const failure = new Error('busy');
    hash.mockRejectedValue(failure);
    await expect(execute(newToken().token)).rejects.toBe(failure);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('passes storage failures through', async () => {
    const failure = new Error('storage failed');
    confirm.mockRejectedValue(failure);
    await expect(execute(newToken().token)).rejects.toBe(failure);
  });
});
