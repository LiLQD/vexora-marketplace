import { AppError } from '../../../shared/errors/app-error.js';
import { type Vnd, vnd } from '../../../shared/money/vnd.js';
import { type Page, readCursor, toPage } from '../../../shared/paging/page.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type { Sellers, WalletEntry, WalletRepository, Withdrawal } from '../domain/wallet.js';

const PAGE_SIZE = 20;

/** What sellers see of the wallet of their own shop. */
export class ViewWallet {
  constructor(
    private readonly wallets: Pick<WalletRepository, 'balance' | 'listEntries' | 'findWithdrawal'>,
    private readonly sellers: Sellers,
  ) {}

  /** Someone without a shop has earned nothing. */
  async balance(userId: string, signal: AbortSignal): Promise<Vnd> {
    const seller = await this.sellers.find(userId, signal);
    return seller ? this.wallets.balance(seller.shopId, signal) : vnd(0);
  }

  async listEntries(
    userId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<Page<WalletEntry>> {
    const after = cursor === undefined ? undefined : readCursor(cursor);
    if (cursor !== undefined && !after) {
      const fields = { cursor: 'is not one that this list returned' };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    const seller = await this.sellers.find(userId, signal);
    if (!seller) return { items: [], nextCursor: null };
    const found = await this.wallets.listEntries(seller.shopId, after, PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ createdAt, id }) => ({ at: createdAt, id }));
  }

  /** A withdrawal of another shop looks like one that does not exist. */
  async findWithdrawal(userId: string, id: string, signal: AbortSignal): Promise<Withdrawal> {
    const seller = isUuid(id) ? await this.sellers.find(userId, signal) : undefined;
    const found = seller && (await this.wallets.findWithdrawal(seller.shopId, id, signal));
    if (!found) throw new AppError('not_found', 'withdrawal_not_found', 'Withdrawal not found');
    return found;
  }
}
