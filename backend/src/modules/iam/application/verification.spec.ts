import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newVerificationToken,
  verificationDigest,
  type VerificationRepository,
  type VerificationSender,
} from '../domain/verification.js';
import { ConfirmVerification } from './confirm-verification.js';
import { RequestVerification } from './request-verification.js';

const reserve = vi.fn<VerificationRepository['reserve']>();
const finishDelivery = vi.fn<VerificationRepository['finishDelivery']>();
const confirm = vi.fn<VerificationRepository['confirm']>();
const send = vi.fn<VerificationSender['send']>();
const { signal } = new AbortController();
const secret = new Error('echoed secret-token SMTP-password');

beforeEach(() => {
  reserve.mockReset().mockResolvedValue(true);
  finishDelivery.mockReset().mockResolvedValue();
  confirm.mockReset().mockResolvedValue(true);
  send.mockReset().mockResolvedValue();
});

describe('RequestVerification', () => {
  const request = new RequestVerification({ reserve, finishDelivery, confirm }, { send });
  const execute = (given = signal) => request.execute('buyer@example.com', given);

  it('sends the token whose digest it reserved, then records the delivery', async () => {
    await execute();
    const [email, digest] = reserve.mock.calls[0]!;
    const token = send.mock.calls[0]![1];
    expect(email).toBe('buyer@example.com');
    expect(verificationDigest(token)).toEqual(digest);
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
    expect(error).toMatchObject({ name: 'VerificationFailure', stage });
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
  const useCase = new ConfirmVerification({ reserve, finishDelivery, confirm });
  const invalid = { kind: 'validation', code: 'invalid_verification_token' };

  it('confirms by digest', async () => {
    const { token, digest } = newVerificationToken();
    await useCase.execute(token, signal);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(digest, signal);
  });

  it('gives malformed and refused tokens the same error', async () => {
    await expect(useCase.execute('invalid', signal)).rejects.toMatchObject(invalid);
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockResolvedValue(false);
    await expect(useCase.execute(newVerificationToken().token, signal)).rejects.toMatchObject(
      invalid,
    );
  });

  it('passes storage failures through', async () => {
    const failure = new Error('storage failed');
    confirm.mockRejectedValue(failure);
    await expect(useCase.execute(newVerificationToken().token, signal)).rejects.toBe(failure);
  });
});
