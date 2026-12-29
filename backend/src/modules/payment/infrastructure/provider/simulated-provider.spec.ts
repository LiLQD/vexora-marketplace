import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signatureOf, SimulatedProvider } from './simulated-provider.js';

const SECRET = 'a secret of at least 32 characters';
const provider = new SimulatedProvider(SECRET);
const message = { payment_id: 'p', transaction_id: 't-1', status: 'succeeded', amount: 1000 };
const bytes = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const body = bytes(message);
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
const forged = { kind: 'unauthenticated', code: 'invalid_signature' };

describe('the simulated provider', () => {
  it('reads its own messages', () => {
    const report = { paymentId: 'p', transactionId: 't-1', outcome: 'succeeded', amount: 1000 };
    expect(provider.read(body, signatureOf(SECRET, body))).toEqual(report);
    expect(provider.read(body, signatureOf(SECRET, body, minutesAgo(4)))).toEqual(report);
  });

  it('signs the time and the exact body', () => {
    const digest = createHmac('sha256', SECRET)
      .update(`1700000000.${body.toString()}`)
      .digest('hex');
    expect(signatureOf(SECRET, body, 1_700_000_000_999)).toBe(`t=1700000000,v1=${digest}`);
  });

  const good = signatureOf(SECRET, body);
  const [time, digest] = good.split(',') as [string, string];
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['of another secret', signatureOf('x'.repeat(32), body)],
    ['of another body', signatureOf(SECRET, bytes({ ...message, amount: 1 }))],
    ['too old', signatureOf(SECRET, body, minutesAgo(6))],
    ['from the future', signatureOf(SECRET, body, minutesAgo(-6))],
    ['with a changed time', `t=${Number(time.slice(2)) + 1},${digest}`],
    ['without a time', digest],
    ['shortened', good.slice(0, -2)],
    ['with more behind it', `${good},v1=x`],
  ])('refuses a signature that is %s', (_name, signature) => {
    expect(() => provider.read(body, signature)).toThrow(expect.objectContaining(forged));
  });

  it.each([undefined, ''])('refuses everything without a secret', (secret) => {
    const open = new SimulatedProvider(secret);
    const signature = signatureOf(secret ?? '', body);
    expect(() => open.read(body, signature)).toThrow(expect.objectContaining(forged));
  });

  it.each([
    'x',
    [],
    {},
    { ...message, status: 'pending' },
    { ...message, amount: '1000' },
    { ...message, amount: 0 },
    { ...message, amount: -1000 },
    { ...message, amount: 1.5 },
    { ...message, transaction_id: '' },
    { ...message, transaction_id: 'x'.repeat(65) },
    { ...message, extra: 'x' },
  ])('refuses the signed message %j', (value) => {
    const signed = bytes(value);
    expect(() => provider.read(signed, signatureOf(SECRET, signed))).toThrow(
      expect.objectContaining({ kind: 'bad_request', code: 'invalid_json' }),
    );
  });
});
