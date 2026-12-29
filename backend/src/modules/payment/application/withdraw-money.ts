import { AppError } from '../../../shared/errors/app-error.js';
import { vnd } from '../../../shared/money/vnd.js';
import {
  accountProblems,
  type BankAccount,
  cleanAccount,
  MIN_WITHDRAWAL,
  type Sellers,
  type WalletRepository,
  type Withdrawal,
} from '../domain/wallet.js';

export type WithdrawalInput = {
  key?: string | undefined;
  amount?: number | undefined;
  bankName?: string | undefined;
  accountNumber?: string | undefined;
  accountName?: string | undefined;
};

/** Takes money off the balance at once. The cleanup is the only place that sends it to the bank. */
export class WithdrawMoney {
  constructor(
    private readonly wallets: Pick<WalletRepository, 'findByKey' | 'withdraw'>,
    private readonly sellers: Sellers,
  ) {}

  /** Can be repeated with the same key. */
  async withdraw(userId: string, input: WithdrawalInput, signal: AbortSignal): Promise<Withdrawal> {
    const { key, ...request } = checked(input);
    const seller = await this.sellers.find(userId, signal);
    // Looked up first, so that a repeated request also works for a shop suspended since.
    const earlier = seller && (await this.wallets.findByKey(seller.shopId, key, signal));
    if (earlier) return same(earlier, request);
    if (!seller?.approved) {
      const message = 'You need an approved shop to withdraw money';
      throw new AppError('conflict', 'shop_not_approved', message);
    }
    const outcome = await this.wallets.withdraw(seller.shopId, key, request, signal);
    if (outcome === 'balance_too_low') {
      const message = 'The balance is lower than this amount';
      throw new AppError('conflict', 'balance_too_low', message);
    }
    // The same key may have arrived twice at once, with different details.
    return same(outcome, request);
  }
}

type Request = { amount: Withdrawal['amount']; account: BankAccount };

function same(found: Withdrawal, { amount, account }: Request): Withdrawal {
  const isSame =
    found.amount === amount &&
    found.account.bankName === account.bankName &&
    found.account.accountNumber === account.accountNumber &&
    found.account.accountName === account.accountName;
  if (isSame) return found;
  const message = 'This Idempotency-Key was used for a withdrawal with other details';
  throw new AppError('conflict', 'idempotency_key_reused', message);
}

function checked(input: WithdrawalInput): Request & { key: string } {
  const { key = '', amount = 0, bankName = '', accountNumber = '', accountName = '' } = input;
  const account = cleanAccount({ bankName, accountNumber, accountName });
  const problems = {
    idempotency_key: /^[A-Za-z0-9_-]{16,64}$/.test(key)
      ? undefined
      : 'the Idempotency-Key header must be 16 to 64 letters, digits, hyphens, or underscores',
    amount: amount >= MIN_WITHDRAWAL ? undefined : `must be at least ${MIN_WITHDRAWAL}`,
    ...accountProblems(account),
  };
  const fields = Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (Object.keys(fields).length > 0) {
    throw new AppError('validation', 'validation_failed', 'Invalid withdrawal fields', { fields });
  }
  return { key, amount: vnd(amount), account };
}
