import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type {
  Orders,
  Payment,
  PaymentProvider,
  PaymentRepository,
  Report,
} from '../domain/payment.js';
import { CleanUpPayments } from './clean-up-payments.js';
import { ReceivePayment } from './receive-payment.js';
import { StartPayment } from './start-payment.js';
import { ViewPayments } from './view-payments.js';

const ORDER = '11111111-2222-4333-8444-abcdefabcdef';
const ID = '99999999-2222-4333-8444-abcdefabcdef';
const KEY = 'a-key-of-16-chars';
const { signal } = new AbortController();
const payment = (status: Payment['status'] = 'pending', id = ID): Payment => ({
  id,
  orderId: ORDER,
  amount: vnd(1000),
  status,
  receivedAmount: null,
  createdAt: new Date(0),
});
const report: Report = {
  paymentId: ID,
  transactionId: 't',
  outcome: 'succeeded',
  amount: vnd(1000),
};
const payments = {
  findByKey: vi.fn<PaymentRepository['findByKey']>(),
  start: vi.fn<PaymentRepository['start']>(),
  find: vi.fn<PaymentRepository['find']>(),
  record: vi.fn<PaymentRepository['record']>(),
  settle: vi.fn<PaymentRepository['settle']>(),
  findUnsettled: vi.fn<PaymentRepository['findUnsettled']>(),
};
const orders = { find: vi.fn<Orders['find']>(), confirm: vi.fn<Orders['confirm']>() };
const read = vi.fn<PaymentProvider['read']>();

beforeEach(() => {
  vi.resetAllMocks();
  payments.start.mockResolvedValue(payment());
  payments.record.mockResolvedValue(payment('received'));
  orders.find.mockResolvedValue({ id: ORDER, total: vnd(1000), isPayable: true });
  orders.confirm.mockResolvedValue('confirmed');
  read.mockReturnValue(report);
});

describe('starting a payment', () => {
  const starting = new StartPayment(payments, orders);
  const start = (input: { key?: string; orderId?: string } = {}) =>
    starting.start('buyer', { key: KEY, orderId: ORDER, ...input }, signal);

  it('takes the amount from the order', async () => {
    await expect(start()).resolves.toEqual(payment());
    const order = expect.objectContaining({ id: ORDER, total: 1000 });
    expect(payments.start).toHaveBeenCalledExactlyOnceWith('buyer', KEY, order, signal);
  });

  it('returns the earlier payment for the same key, also when the order is closed', async () => {
    payments.findByKey.mockResolvedValue(payment('paid'));
    await expect(start({ orderId: ORDER.toUpperCase() })).resolves.toEqual(payment('paid'));
    await expect(start({ orderId: ID })).rejects.toMatchObject({ code: 'idempotency_key_reused' });
    expect(orders.find).not.toHaveBeenCalled();
    expect(payments.start).not.toHaveBeenCalled();
  });

  it('refuses an order that cannot be paid', async () => {
    orders.find.mockResolvedValue({ id: ORDER, total: vnd(1000), isPayable: false });
    await expect(start()).rejects.toMatchObject({ kind: 'conflict', code: 'order_not_payable' });
    expect(payments.start).not.toHaveBeenCalled();
  });

  it.each([
    [{ key: 'short' }, ['idempotency_key']],
    [{ key: 'with spaces in the key' }, ['idempotency_key']],
    [{ key: '', orderId: '' }, ['idempotency_key', 'order_id']],
  ])('refuses %j', async (input, fields) => {
    const error = await start(input).catch((thrown) => thrown);
    expect(error).toMatchObject({ code: 'validation_failed' });
    expect(Object.keys(error.fields)).toEqual(fields);
    expect(payments.findByKey).not.toHaveBeenCalled();
  });
});

it('reports unknown payments without asking for impossible IDs', async () => {
  const views = new ViewPayments(payments);
  const missing = { kind: 'not_found', code: 'payment_not_found' };
  await expect(views.find('buyer', 'x', signal)).rejects.toMatchObject(missing);
  expect(payments.find).not.toHaveBeenCalled();
  await expect(views.find('buyer', ID, signal)).rejects.toMatchObject(missing);
  expect(payments.find).toHaveBeenCalledExactlyOnceWith('buyer', ID, signal);
});

describe('receiving a payment', () => {
  const receiving = new ReceivePayment({ read }, payments, orders);
  const receive = () => receiving.receive(Buffer.from('x'), 'signature', signal);

  it('saves the money first, then tells the order', async () => {
    await receive();
    expect(payments.record).toHaveBeenCalledExactlyOnceWith(report, signal);
    expect(payments.settle).toHaveBeenCalledExactlyOnceWith(ID, 'paid', signal);
    const calls = [payments.record, orders.confirm, payments.settle].map(
      ({ mock }) => mock.invocationCallOrder[0]!,
    );
    expect(calls).toEqual(calls.toSorted((a, b) => a - b));
  });

  it('owes the money back when the order was cancelled', async () => {
    orders.confirm.mockResolvedValue('cancelled');
    await receive();
    expect(payments.settle).toHaveBeenCalledExactlyOnceWith(ID, 'refund_due', signal);
  });

  it.each(['pending', 'failed', 'paid', 'refund_due'] as const)(
    'leaves the order alone when the payment is %s',
    async (status) => {
      payments.record.mockResolvedValue(payment(status));
      await receive();
      expect(orders.confirm).not.toHaveBeenCalled();
    },
  );

  it('refuses messages that match no payment', async () => {
    payments.record.mockResolvedValueOnce(undefined).mockResolvedValueOnce('transaction_conflict');
    await expect(receive()).rejects.toMatchObject({ code: 'payment_not_found' });
    await expect(receive()).rejects.toMatchObject({ code: 'transaction_conflict' });
    read.mockReturnValue({ ...report, paymentId: 'x' });
    await expect(receive()).rejects.toMatchObject({ code: 'payment_not_found' });
    expect(payments.record).toHaveBeenCalledTimes(2);
    expect(orders.confirm).not.toHaveBeenCalled();
  });

  it('records nothing that the provider did not send', async () => {
    read.mockImplementation(() => {
      throw new Error('forged');
    });
    await expect(receive()).rejects.toThrow('forged');
    expect(payments.record).not.toHaveBeenCalled();
  });
});

describe('the payment cleanup', () => {
  const cleanup = new CleanUpPayments(payments, orders);

  it('settles what is left, and goes on after a failure', async () => {
    const all = Array.from({ length: 100 }, (_, i) => payment('received', String(i)));
    payments.findUnsettled.mockResolvedValue(all);
    const failure = new Error('x');
    orders.confirm.mockRejectedValueOnce(failure).mockResolvedValueOnce('cancelled');
    await expect(cleanup.run(signal)).resolves.toEqual({
      settled: 99,
      failures: [failure],
      more: false,
    });
    expect(payments.settle.mock.calls.slice(0, 2).map(([id, to]) => [id, to])).toEqual([
      ['1', 'refund_due'],
      ['2', 'paid'],
    ]);
    await expect(cleanup.run(signal)).resolves.toMatchObject({ settled: 100, more: true });
  });

  it('stops between payments, which is not a failure', async () => {
    const stop = new AbortController();
    payments.findUnsettled.mockResolvedValue([payment('received'), payment('received')]);
    orders.confirm.mockImplementationOnce(async () => {
      stop.abort();
      throw new Error('aborted');
    });
    await expect(cleanup.run(stop.signal)).resolves.toMatchObject({ settled: 0, failures: [] });
    expect(orders.confirm).toHaveBeenCalledOnce();
  });
});
