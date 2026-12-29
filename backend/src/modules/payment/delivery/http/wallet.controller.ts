import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { ViewWallet } from '../../application/view-wallet.js';
import { WithdrawMoney } from '../../application/withdraw-money.js';
import { isAdded, type WalletEntry, type Withdrawal } from '../../domain/wallet.js';

const soon = () => AbortSignal.timeout(2_000);

/** The money of the logged-in seller's shop. */
@Controller('api/v1/wallet')
@UseGuards(SessionGuard)
export class WalletController {
  private readonly withdrawalsByIp = new RateLimiter(20, 60_000);

  constructor(
    private readonly wallet: ViewWallet,
    private readonly withdrawals: WithdrawMoney,
  ) {}

  @Get()
  async balance(@CurrentUser() user: User) {
    return { balance: await this.wallet.balance(user.id, soon()) };
  }

  @Get('entries')
  async listEntries(@CurrentUser() user: User, @Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const position = cursor === undefined || typeof cursor === 'string' ? cursor : '';
    const { items, nextCursor } = await this.wallet.listEntries(user.id, position, soon());
    return { entries: items.map(presentEntry), next_cursor: nextCursor };
  }

  @Post('withdrawals')
  async withdraw(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many withdrawals; retry later';
    this.withdrawalsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const body = await readJsonBody(request, {
      fields: ['bank_name', 'account_number', 'account_name'],
      integers: ['amount'],
      limit: 4096,
      expected:
        'Expected one JSON object with text fields bank_name, account_number, and account_name, and a whole number amount',
    });
    const input = {
      key: request.get('idempotency-key'),
      amount: body.amount,
      bankName: body.bank_name,
      accountNumber: body.account_number,
      accountName: body.account_name,
    };
    return present(await this.withdrawals.withdraw(user.id, input, soon()));
  }

  @Get('withdrawals/:id')
  async findWithdrawal(@CurrentUser() user: User, @Param('id') id: string) {
    return present(await this.wallet.findWithdrawal(user.id, id, soon()));
  }
}

const presentEntry = ({ id, kind, amount, orderId, withdrawalId, createdAt }: WalletEntry) => ({
  id,
  kind,
  amount: isAdded(kind) ? amount : 0 - amount,
  order_id: orderId,
  withdrawal_id: withdrawalId,
  created_at: createdAt,
});

/** Shows only enough of the account to recognize it. */
const present = ({ id, amount, account, status, createdAt }: Withdrawal) => ({
  id,
  amount,
  status,
  bank_name: account.bankName,
  account_last4: account.accountNumber.slice(-4),
  created_at: createdAt,
});
