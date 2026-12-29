import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type {
  Orders,
  Payment,
  PaymentProvider,
  PaymentRepository,
  Report,
  Unfinished,
} from '../domain/payment.js';
import { CleanUpPayments } from './clean-up-payments.js';
import { ReceivePayment } from './receive-payment.js';
import { RefundOrder } from './refund-order.js';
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
  refundBy: null,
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
  requestRefund: vi.fn<PaymentRepository['requestRefund']>(),
  decideRefund: vi.fn<PaymentRepository['decideRefund']>(),
  markRefunded: vi.fn<PaymentRepository['markRefunded']>(),
  findUnfinished: vi.fn<PaymentRepository['findUnfinished']>(),
};
const orders = {
  find: vi.fn<Orders['find']>(),
  findSold: vi.fn<Orders['findSold']>(),
  confirm: vi.fn<Orders['confirm']>(),
  refund: vi.fn<Orders['refund']>(),
};
const read = vi.fn<PaymentProvider['read']>();
const sendBack = vi.fn<PaymentProvider['refund']>();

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
    orders.confirm.mockResolvedValue('closed');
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

describe('refunding an order', () => {
  const refunds = new RefundOrder(payments, orders);
  const asked = (refundBy: 'buyer' | 'seller') => ({ ...payment('refunding'), refundBy });
  const refused = { kind: 'conflict', code: 'order_not_refundable' };
  beforeEach(() => {
    orders.findSold.mockResolvedValue({ id: ORDER });
    orders.refund.mockResolvedValue('refunded');
  });

  it('asks the order, and then owes the money', async () => {
    payments.requestRefund
      .mockResolvedValueOnce(asked('buyer'))
      .mockResolvedValueOnce(payment('refund_due'));
    await expect(refunds.byBuyer('user', ORDER, signal)).resolves.toEqual(payment('refund_due'));
    expect(orders.find).toHaveBeenCalledExactlyOnceWith('user', ORDER, signal);
    expect(orders.refund).toHaveBeenCalledExactlyOnceWith(ORDER, 'buyer', signal);
    expect(payments.decideRefund).toHaveBeenCalledExactlyOnceWith(
      ID,
      'buyer',
      'refund_due',
      signal,
    );
  });

  it('keeps the payment when the order refuses', async () => {
    payments.requestRefund.mockResolvedValue(asked('seller'));
    orders.refund.mockResolvedValue('refused');
    await expect(refunds.bySeller('user', ORDER, signal)).rejects.toMatchObject(refused);
    expect(orders.findSold).toHaveBeenCalledExactlyOnceWith('user', ORDER, signal);
    expect(payments.decideRefund).toHaveBeenCalledExactlyOnceWith(ID, 'seller', 'paid', signal);
  });

  it('tells the order of its money, and answers an earlier request, before its own', async () => {
    payments.requestRefund
      .mockResolvedValueOnce(payment('received'))
      .mockResolvedValueOnce(asked('buyer'))
      .mockResolvedValueOnce(asked('seller'))
      .mockResolvedValueOnce(payment('refund_due'));
    orders.refund.mockResolvedValueOnce('refused');
    await expect(refunds.bySeller('user', ORDER, signal)).resolves.toEqual(payment('refund_due'));
    expect(payments.settle).toHaveBeenCalledExactlyOnceWith(ID, 'paid', signal);
    expect(orders.refund.mock.calls.map(([, by]) => by)).toEqual(['buyer', 'seller']);
  });

  it('refuses an order without a payment', async () => {
    payments.requestRefund.mockResolvedValue(undefined);
    await expect(refunds.byBuyer('user', ORDER, signal)).rejects.toMatchObject(refused);
    expect(orders.refund).not.toHaveBeenCalled();
  });
});

describe('the payment cleanup', () => {
  const cleanup = new CleanUpPayments(payments, orders, { refund: sendBack });
  const debt = (paymentId: string) => ({ paymentId, transactionId: 't', amount: vnd(1000) });
  const waiting = (work: Partial<Unfinished>) =>
    payments.findUnfinished.mockResolvedValue({ received: [], refunding: [], owed: [], ...work });

  it('settles payments, answers requests, and returns money', async () => {
    waiting({
      received: [payment('received', 'a')],
      refunding: [{ ...payment('refunding', 'b'), refundBy: 'seller' }],
      owed: [debt('c')],
    });
    orders.refund.mockResolvedValue('refunded');
    await expect(cleanup.run(signal)).resolves.toEqual({
      settled: 1,
      decided: 1,
      refunded: 1,
      failures: [],
      more: false,
    });
    const any = expect.any(AbortSignal);
    expect(payments.settle).toHaveBeenCalledExactlyOnceWith('a', 'paid', any);
    expect(payments.decideRefund).toHaveBeenCalledExactlyOnceWith('b', 'seller', 'refund_due', any);
    expect(sendBack).toHaveBeenCalledExactlyOnceWith(debt('c'), any);
    expect(payments.markRefunded).toHaveBeenCalledExactlyOnceWith('c', any);
  });

  it('still owes money that the provider did not return, and goes on', async () => {
    const owed = Array.from({ length: 100 }, (_, i) => debt(String(i)));
    waiting({ owed });
    const failure = new Error('x');
    sendBack.mockRejectedValueOnce(failure);
    await expect(cleanup.run(signal)).resolves.toMatchObject({
      refunded: 99,
      failures: [failure],
      more: false,
    });
    expect(payments.markRefunded).not.toHaveBeenCalledWith('0', expect.anything());
    await expect(cleanup.run(signal)).resolves.toMatchObject({ refunded: 100, more: true });
  });

  it('stops between payments, which is not a failure', async () => {
    const stop = new AbortController();
    waiting({ received: [payment('received'), payment('received')], owed: [debt('c')] });
    orders.confirm.mockImplementationOnce(async () => {
      stop.abort();
      throw new Error('aborted');
    });
    await expect(cleanup.run(stop.signal)).resolves.toMatchObject({ settled: 0, failures: [] });
    expect(orders.confirm).toHaveBeenCalledOnce();
    expect(sendBack).not.toHaveBeenCalled();
  });
});
