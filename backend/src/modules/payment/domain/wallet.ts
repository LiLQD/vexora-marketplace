import { type Vnd, vnd } from '../../../shared/money/vnd.js';
import type { Position } from '../../../shared/paging/page.js';
import { plainTextProblem, tidyText } from '../../../shared/text/plain-text.js';

const COMMISSION_PERCENT = 5;
/** What Vexora keeps of a sale, rounded down in the seller's favour. */
export const commissionOf = (total: Vnd): Vnd =>
  vnd(Math.floor(vnd(total * COMMISSION_PERCENT) / 100));

export const MIN_WITHDRAWAL = vnd(50_000);

/** 'sale' and 'withdrawal_returned' add their amount to the balance, the others take it away. */
export type EntryKind = 'sale' | 'commission' | 'withdrawal' | 'withdrawal_returned';
export const isAdded = (kind: EntryKind): boolean =>
  kind === 'sale' || kind === 'withdrawal_returned';

export type WalletEntry = {
  id: string;
  kind: EntryKind;
  amount: Vnd;
  orderId: string | null;
  withdrawalId: string | null;
  createdAt: Date;
};

/** Personal data: it must never be logged. */
export type BankAccount = { bankName: string; accountNumber: string; accountName: string };

/**
 * - pending: the money left the balance, and the bank has not answered yet.
 * - paid: the bank took the order.
 * - rejected: the bank refused, and the money is back in the balance.
 */
export type WithdrawalStatus = 'pending' | 'paid' | 'rejected';
export type Withdrawal = {
  id: string;
  amount: Vnd;
  account: BankAccount;
  status: WithdrawalStatus;
  createdAt: Date;
};
export type Payout = Pick<Withdrawal, 'id' | 'amount' | 'account'>;

/** Tidies the texts, and removes the spaces that people write into account numbers. */
export const cleanAccount = (account: BankAccount): BankAccount => ({
  bankName: tidyText(account.bankName),
  accountNumber: account.accountNumber.replaceAll(/[ .-]/g, ''),
  accountName: tidyText(account.accountName),
});

/** Expects a clean account. */
export const accountProblems = ({ bankName, accountNumber, accountName }: BankAccount) => ({
  bank_name: bankName === '' ? 'is required' : plainTextProblem(bankName, 100),
  account_number: /^\d{6,19}$/.test(accountNumber) ? undefined : 'must have 6 to 19 digits',
  account_name: accountName === '' ? 'is required' : plainTextProblem(accountName, 100),
});

/** Implemented by an adapter for each bank. */
export interface Bank {
  /**
   * Sends money. Repeating it for the same payout must not send it twice, and must
   * give the same answer.
   */
  payOut(payout: Payout, signal: AbortSignal): Promise<'paid' | 'rejected'>;
}

/** Implemented by order. */
export interface Earnings {
  /** Completed orders whose seller may not have the money yet. */
  findEarned(limit: number, signal: AbortSignal): Promise<{ id: string; shopId: string }[]>;
  /** Can be repeated. */
  markCredited(orderId: string, signal: AbortSignal): Promise<void>;
}

/** Implemented by vendor. */
export interface Sellers {
  find(
    userId: string,
    signal: AbortSignal,
  ): Promise<{ shopId: string; approved: boolean } | undefined>;
}

/** An aborted signal must leave no later effect. */
export interface WalletRepository {
  /**
   * Adds what the buyer paid, less the commission, once for each order. Returns
   * 'waiting' while the payment is still being settled, and 'unpaid' if there is none.
   */
  credit(
    order: { id: string; shopId: string },
    signal: AbortSignal,
  ): Promise<'credited' | 'waiting' | 'unpaid'>;
  balance(shopId: string, signal: AbortSignal): Promise<Vnd>;
  /** The newest first, starting behind a position. */
  listEntries(
    shopId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<WalletEntry[]>;
  findByKey(shopId: string, key: string, signal: AbortSignal): Promise<Withdrawal | undefined>;
  /**
   * Takes the money off the balance. If the shop already used the key, returns that
   * withdrawal instead.
   */
  withdraw(
    shopId: string,
    key: string,
    request: { amount: Vnd; account: BankAccount },
    signal: AbortSignal,
  ): Promise<Withdrawal | 'balance_too_low'>;
  findWithdrawal(
    shopId: string,
    withdrawalId: string,
    signal: AbortSignal,
  ): Promise<Withdrawal | undefined>;
  /** Withdrawals that the bank has not answered yet, the oldest first. */
  findPayouts(limit: number, signal: AbortSignal): Promise<Payout[]>;
  /** Records the bank's answer, once. Rejected money returns to the balance. */
  finish(withdrawalId: string, outcome: 'paid' | 'rejected', signal: AbortSignal): Promise<void>;
}
