import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import { type Vnd, vnd } from '../../../../shared/money/vnd.js';
import type { Position } from '../../../../shared/paging/page.js';
import {
  type BankAccount,
  commissionOf,
  type EntryKind,
  isAdded,
  type WalletRepository,
  type Withdrawal,
} from '../../domain/wallet.js';
import { payments, walletEntries, wallets, withdrawals } from './schema.js';

const now = sql`statement_timestamp()`;
const columns = {
  id: withdrawals.id,
  amount: withdrawals.amount,
  account: {
    bankName: withdrawals.bankName,
    accountNumber: withdrawals.accountNumber,
    accountName: withdrawals.accountName,
  },
  status: withdrawals.status,
  createdAt: withdrawals.createdAt,
};

/** Every change locks the wallet first, so changes of one wallet happen one after another. */
export class PostgresWalletRepository implements WalletRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(walletEntries).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Payment schema unavailable; run make migrate', { cause });
    }
  }

  async credit({ id: orderId, shopId }: { id: string; shopId: string }, signal: AbortSignal) {
    return this.translated('credit order', () =>
      this.database.transaction(signal, async (tx) => {
        const [payment] = await tx
          .select({ status: payments.status, amount: payments.amount })
          .from(payments)
          .where(
            and(
              eq(payments.orderId, orderId),
              inArray(payments.status, ['received', 'paid', 'refunding']),
            ),
          );
        if (!payment) return 'unpaid';
        if (payment.status !== 'paid') return 'waiting';
        await tx
          .insert(wallets)
          .values({ shopId, balance: vnd(0), updatedAt: now })
          .onConflictDoNothing();
        await lockWallet(tx, shopId);
        const [known] = await tx
          .select({ id: walletEntries.id })
          .from(walletEntries)
          .where(and(eq(walletEntries.orderId, orderId), eq(walletEntries.kind, 'sale')));
        if (known) return 'credited';
        await addEntry(tx, shopId, 'sale', payment.amount, { orderId });
        const commission = commissionOf(payment.amount);
        if (commission > 0) await addEntry(tx, shopId, 'commission', commission, { orderId });
        return 'credited';
      }),
    );
  }

  async balance(shopId: string, signal: AbortSignal): Promise<Vnd> {
    return this.translated('view balance', () =>
      this.database.transaction(signal, async (tx) => {
        const [found] = await tx
          .select({ balance: wallets.balance })
          .from(wallets)
          .where(eq(wallets.shopId, shopId));
        return found?.balance ?? vnd(0);
      }),
    );
  }

  async listEntries(
    shopId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ) {
    const { id, kind, amount, orderId, withdrawalId, createdAt } = walletEntries;
    const isBehind = after && sql`(${createdAt}, ${id}) < (${after.at.toISOString()}, ${after.id})`;
    return this.translated('list wallet entries', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ id, kind, amount, orderId, withdrawalId, createdAt })
          .from(walletEntries)
          .where(and(eq(walletEntries.shopId, shopId), isBehind))
          .orderBy(desc(createdAt), desc(id))
          .limit(limit),
      ),
    );
  }

  async findByKey(shopId: string, key: string, signal: AbortSignal) {
    return this.translated('find withdrawal by key', () =>
      this.database.transaction(signal, (tx) => byKey(tx, shopId, key)),
    );
  }

  async withdraw(
    shopId: string,
    key: string,
    { amount, account }: { amount: Vnd; account: BankAccount },
    signal: AbortSignal,
  ): Promise<Withdrawal | 'balance_too_low'> {
    return this.translated('withdraw money', () =>
      this.database.transaction(signal, async (tx) => {
        const balance = await lockWallet(tx, shopId);
        const earlier = await byKey(tx, shopId, key);
        if (earlier) return earlier;
        if (balance === undefined || balance < amount) return 'balance_too_low';
        const [added] = await tx
          .insert(withdrawals)
          .values({
            ...account,
            shopId,
            idempotencyKey: key,
            amount,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: withdrawals.id });
        await addEntry(tx, shopId, 'withdrawal', amount, { withdrawalId: added!.id });
        return (await byKey(tx, shopId, key))!;
      }),
    );
  }

  async findWithdrawal(shopId: string, withdrawalId: string, signal: AbortSignal) {
    return this.translated('find withdrawal', () =>
      this.database.transaction(signal, async (tx): Promise<Withdrawal | undefined> => {
        const [found] = await tx
          .select(columns)
          .from(withdrawals)
          .where(and(eq(withdrawals.id, withdrawalId), eq(withdrawals.shopId, shopId)));
        return found;
      }),
    );
  }

  async findPayouts(limit: number, signal: AbortSignal) {
    return this.translated('find payouts', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({ id: columns.id, amount: columns.amount, account: columns.account })
          .from(withdrawals)
          // Written out rather than sent as a parameter, so that the partial index always matches.
          .where(sql`${withdrawals.status} = 'pending'`)
          .orderBy(withdrawals.updatedAt)
          .limit(limit),
      ),
    );
  }

  async finish(withdrawalId: string, outcome: 'paid' | 'rejected', signal: AbortSignal) {
    await this.translated('finish withdrawal', () =>
      this.database.transaction(signal, async (tx) => {
        // Another process may have recorded the same answer already.
        const [finished] = await tx
          .update(withdrawals)
          .set({ status: outcome, updatedAt: now })
          .where(and(eq(withdrawals.id, withdrawalId), eq(withdrawals.status, 'pending')))
          .returning({ shopId: withdrawals.shopId, amount: withdrawals.amount });
        if (!finished || outcome === 'paid') return;
        const { shopId, amount } = finished;
        await addEntry(tx, shopId, 'withdrawal_returned', amount, { withdrawalId });
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Wallets are temporarily unavailable');
    }
  }
}

async function lockWallet(tx: Transaction, shopId: string): Promise<Vnd | undefined> {
  const [found] = await tx
    .select({ balance: wallets.balance })
    .from(wallets)
    .where(eq(wallets.shopId, shopId))
    .for('update');
  return found?.balance;
}

/** The only place that changes a balance, always together with the entry that explains it. */
async function addEntry(
  tx: Transaction,
  shopId: string,
  kind: EntryKind,
  amount: Vnd,
  reason: { orderId: string } | { withdrawalId: string },
): Promise<void> {
  await tx.insert(walletEntries).values({ shopId, kind, amount, ...reason, createdAt: now });
  const balance = isAdded(kind)
    ? sql`${wallets.balance} + ${amount}`
    : sql`${wallets.balance} - ${amount}`;
  await tx.update(wallets).set({ balance, updatedAt: now }).where(eq(wallets.shopId, shopId));
}

async function byKey(
  tx: Transaction,
  shopId: string,
  key: string,
): Promise<Withdrawal | undefined> {
  const [found] = await tx
    .select(columns)
    .from(withdrawals)
    .where(and(eq(withdrawals.shopId, shopId), eq(withdrawals.idempotencyKey, key)));
  return found;
}
