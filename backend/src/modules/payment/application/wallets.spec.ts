import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import type {
  Bank,
  Earnings,
  Sellers,
  WalletEntry,
  WalletRepository,
  Withdrawal,
} from '../domain/wallet.js';
import { CleanUpWallets } from './clean-up-wallets.js';
import { ViewWallet } from './view-wallet.js';
import { WithdrawMoney } from './withdraw-money.js';

const ID = '99999999-2222-4333-8444-abcdefabcdef';
const KEY = 'a-key-of-16-chars';
const { signal } = new AbortController();
const account = { bankName: 'ACB', accountNumber: '0123456789', accountName: 'AN' };
const amount = vnd(60_000);
const withdrawal: Withdrawal = {
  id: ID,
  amount,
  account,
  status: 'pending',
  createdAt: new Date(0),
};
const wallets = {
  credit: vi.fn<WalletRepository['credit']>(),
  balance: vi.fn<WalletRepository['balance']>(),
  listEntries: vi.fn<WalletRepository['listEntries']>(),
  findByKey: vi.fn<WalletRepository['findByKey']>(),
  withdraw: vi.fn<WalletRepository['withdraw']>(),
  findWithdrawal: vi.fn<WalletRepository['findWithdrawal']>(),
  findPayouts: vi.fn<WalletRepository['findPayouts']>(),
  finish: vi.fn<WalletRepository['finish']>(),
};
const find = vi.fn<Sellers['find']>();
const earnings = {
  findEarned: vi.fn<Earnings['findEarned']>(),
  markCredited: vi.fn<Earnings['markCredited']>(),
};
const payOut = vi.fn<Bank['payOut']>();

beforeEach(() => {
  vi.resetAllMocks();
  find.mockResolvedValue({ shopId: 'shop', approved: true });
  wallets.withdraw.mockResolvedValue(withdrawal);
});

describe('withdrawing money', () => {
  const withdrawals = new WithdrawMoney(wallets, { find });
  const input = { key: KEY, amount: 60_000, ...account };
  const withdraw = (changes = {}) => withdrawals.withdraw('user', { ...input, ...changes }, signal);

  it('takes it from the shop of the user', async () => {
    await expect(withdraw({ accountNumber: '0123 456 789' })).resolves.toEqual(withdrawal);
    expect(find).toHaveBeenCalledExactlyOnceWith('user', signal);
    const request = { amount, account };
    expect(wallets.withdraw).toHaveBeenCalledExactlyOnceWith('shop', KEY, request, signal);
  });

  it('returns the earlier withdrawal for the same key, also when the shop is suspended', async () => {
    find.mockResolvedValue({ shopId: 'shop', approved: false });
    wallets.findByKey.mockResolvedValue({ ...withdrawal, status: 'paid' });
    await expect(withdraw()).resolves.toMatchObject({ status: 'paid' });
    expect(wallets.withdraw).not.toHaveBeenCalled();
  });

  it.each([
    [{ amount: 70_000 }],
    [{ bankName: 'VCB' }],
    [{ accountNumber: '9876543210' }],
    [{ accountName: 'BINH' }],
  ])('refuses a key that was used with other details: %j', async (changes) => {
    const reused = { code: 'idempotency_key_reused' };
    // Also when both requests arrived at once, and the repository found the other one.
    await expect(withdraw(changes)).rejects.toMatchObject(reused);
    wallets.findByKey.mockResolvedValue(withdrawal);
    await expect(withdraw(changes)).rejects.toMatchObject(reused);
  });

  it.each([[undefined], [{ shopId: 'shop', approved: false }]])(
    'refuses a seller like %j',
    async (seller) => {
      find.mockResolvedValue(seller);
      await expect(withdraw()).rejects.toMatchObject({ code: 'shop_not_approved' });
      expect(wallets.withdraw).not.toHaveBeenCalled();
    },
  );

  it('refuses more than the balance', async () => {
    wallets.withdraw.mockResolvedValue('balance_too_low');
    await expect(withdraw()).rejects.toMatchObject({ kind: 'conflict', code: 'balance_too_low' });
  });

  it.each([
    [{ key: undefined }, 'idempotency_key'],
    [{ key: 'short' }, 'idempotency_key'],
    [{ amount: undefined }, 'amount'],
    [{ amount: 49_999 }, 'amount'],
    [{ amount: -60_000 }, 'amount'],
    [{ bankName: ' ' }, 'bank_name'],
    [{ accountNumber: undefined }, 'account_number'],
    [{ accountName: '' }, 'account_name'],
  ])('refuses %j', async (changes, field) => {
    const error = { code: 'validation_failed', fields: { [field]: expect.any(String) } };
    await expect(withdraw(changes)).rejects.toMatchObject(error);
    expect(find).not.toHaveBeenCalled();
  });

  it('allows the lowest amount', async () => {
    wallets.withdraw.mockResolvedValue({ ...withdrawal, amount: vnd(50_000) });
    await expect(withdraw({ amount: 50_000 })).resolves.toMatchObject({ amount: 50_000 });
  });
});

describe('viewing a wallet', () => {
  const views = new ViewWallet(wallets, { find });
  const notFound = { code: 'withdrawal_not_found' };

  it('is empty for someone without a shop', async () => {
    find.mockResolvedValue(undefined);
    await expect(views.balance('user', signal)).resolves.toBe(0);
    const none = { items: [], nextCursor: null };
    await expect(views.listEntries('user', undefined, signal)).resolves.toEqual(none);
    await expect(views.findWithdrawal('user', ID, signal)).rejects.toMatchObject(notFound);
    expect(wallets.balance).not.toHaveBeenCalled();
  });

  it('shows the shop of the user, also a suspended one', async () => {
    find.mockResolvedValue({ shopId: 'shop', approved: false });
    wallets.balance.mockResolvedValue(vnd(5));
    wallets.findWithdrawal.mockResolvedValueOnce(withdrawal);
    await expect(views.balance('user', signal)).resolves.toBe(5);
    await expect(views.findWithdrawal('user', ID, signal)).resolves.toEqual(withdrawal);
    expect(wallets.findWithdrawal).toHaveBeenCalledExactlyOnceWith('shop', ID, signal);
    await expect(views.findWithdrawal('user', ID, signal)).rejects.toMatchObject(notFound);
    await expect(views.findWithdrawal('user', 'x', signal)).rejects.toMatchObject(notFound);
  });

  it('lists entries in pages', async () => {
    const entries = Array.from({ length: 21 }, (_, i): WalletEntry => ({
      id: ID,
      kind: 'sale',
      amount,
      orderId: ID,
      withdrawalId: null,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    }));
    wallets.listEntries.mockResolvedValue(entries);
    const { items, nextCursor } = await views.listEntries('user', undefined, signal);
    expect(items).toEqual(entries.slice(0, 20));
    await views.listEntries('user', nextCursor!, signal);
    const last = { at: entries[19]!.createdAt, id: ID };
    expect(wallets.listEntries).toHaveBeenLastCalledWith('shop', last, 21, signal);
    const invalid = { code: 'validation_failed' };
    await expect(views.listEntries('user', 'x', signal)).rejects.toMatchObject(invalid);
  });
});

describe('the wallet cleanup', () => {
  const cleanup = new CleanUpWallets(wallets, earnings, { payOut });
  const order = (id: string) => ({ id, shopId: 'shop' });
  const any = expect.any(AbortSignal);

  beforeEach(() => {
    earnings.findEarned.mockResolvedValue([]);
    wallets.findPayouts.mockResolvedValue([]);
    wallets.credit.mockResolvedValue('credited');
    payOut.mockResolvedValue('paid');
  });

  it('pays sellers first, and then lets the order remember it', async () => {
    earnings.findEarned.mockResolvedValue(['a', 'waiting', 'unpaid'].map(order));
    wallets.credit.mockImplementation(async ({ id }) =>
      id === 'waiting' || id === 'unpaid' ? id : 'credited',
    );
    const done = { credited: 1, unpaid: 1, withdrawn: 0, failures: [], more: false };
    await expect(cleanup.run(signal)).resolves.toEqual(done);
    expect(earnings.markCredited.mock.calls).toEqual([
      ['a', any],
      ['unpaid', any],
    ]);
    const [credited] = wallets.credit.mock.invocationCallOrder;
    expect(credited).toBeLessThan(earnings.markCredited.mock.invocationCallOrder[0]!);
  });

  it.each(['paid', 'rejected'] as const)(
    'records that the bank %s a withdrawal',
    async (outcome) => {
      const payout = { id: ID, amount, account };
      wallets.findPayouts.mockResolvedValue([payout]);
      payOut.mockResolvedValue(outcome);
      await expect(cleanup.run(signal)).resolves.toMatchObject({ withdrawn: 1 });
      expect(payOut).toHaveBeenCalledExactlyOnceWith(payout, any);
      expect(wallets.finish).toHaveBeenCalledExactlyOnceWith(ID, outcome, any);
    },
  );

  it('goes on after a failure, and only repeats at once when that helps', async () => {
    const payouts = Array.from({ length: 100 }, (_, i) => ({ id: `${i}`, amount, account }));
    wallets.findPayouts.mockResolvedValue(payouts);
    const failure = new Error('x');
    payOut.mockRejectedValueOnce(failure);
    const partly = { withdrawn: 99, failures: [failure], more: false };
    await expect(cleanup.run(signal)).resolves.toMatchObject(partly);
    expect(wallets.finish).not.toHaveBeenCalledWith('0', 'paid', any);
    await expect(cleanup.run(signal)).resolves.toMatchObject({ withdrawn: 100, more: true });
    earnings.findEarned.mockResolvedValue([order('a')]);
    wallets.credit.mockResolvedValue('waiting');
    await expect(cleanup.run(signal)).resolves.toMatchObject({ credited: 0, more: false });
  });

  it('stops between items, which is not a failure', async () => {
    const stop = new AbortController();
    earnings.findEarned.mockResolvedValue([order('a'), order('b')]);
    wallets.findPayouts.mockResolvedValue([{ id: ID, amount, account }]);
    wallets.credit.mockImplementationOnce(async () => {
      stop.abort();
      throw new Error('aborted');
    });
    await expect(cleanup.run(stop.signal)).resolves.toMatchObject({ credited: 0, failures: [] });
    expect(wallets.credit).toHaveBeenCalledOnce();
    expect(payOut).not.toHaveBeenCalled();
  });
});
