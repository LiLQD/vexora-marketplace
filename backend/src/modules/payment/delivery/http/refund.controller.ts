import { Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { RefundOrder } from '../../application/refund-order.js';
import type { Payment } from '../../domain/payment.js';

// A refund changes the payment, the order, and the stock one after another.
const soon = () => AbortSignal.timeout(5_000);

/** Paid orders end here rather than in the order module, because their money has to go back. */
@Controller('api/v1')
@UseGuards(SessionGuard)
export class RefundController {
  private readonly refundsByIp = new RateLimiter(60, 60_000);

  constructor(private readonly refunds: RefundOrder) {}

  @Post('orders/:id/refund')
  @HttpCode(200)
  async byBuyer(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    this.limit(request);
    return present(await this.refunds.byBuyer(user.id, id, soon()));
  }

  @Post('shop-orders/:id/refund')
  @HttpCode(200)
  async bySeller(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    this.limit(request);
    return present(await this.refunds.bySeller(user.id, id, soon()));
  }

  private limit(request: Request): void {
    const message = 'Too many refunds; retry later';
    this.refundsByIp.enforce(request.socket.remoteAddress ?? '', message);
  }
}

const present = ({ orderId, receivedAmount, status }: Payment) => ({
  order_id: orderId,
  amount: receivedAmount,
  status,
});
