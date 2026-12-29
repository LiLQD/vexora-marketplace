import { Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { StartPayment } from '../../application/start-payment.js';
import { ViewPayments } from '../../application/view-payments.js';
import type { Payment } from '../../domain/payment.js';

const soon = () => AbortSignal.timeout(2_000);

/** The payments of the logged-in user. */
@Controller('api/v1/payments')
@UseGuards(SessionGuard)
export class PaymentController {
  private readonly startsByIp = new RateLimiter(20, 60_000);

  constructor(
    private readonly payments: StartPayment,
    private readonly views: ViewPayments,
  ) {}

  @Post()
  async start(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many payments; retry later';
    this.startsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { order_id: orderId } = await readJsonBody(request, {
      fields: ['order_id'],
      limit: 1024,
      expected: 'Expected one JSON object with a string order_id field',
    });
    const input = { key: request.get('idempotency-key'), orderId };
    return present(await this.payments.start(user.id, input, soon()));
  }

  @Get(':id')
  async find(@CurrentUser() user: User, @Param('id') id: string) {
    return present(await this.views.find(user.id, id, soon()));
  }
}

const present = ({ id, orderId, amount, status, receivedAmount, createdAt }: Payment) => ({
  id,
  order_id: orderId,
  amount,
  status,
  received_amount: receivedAmount,
  created_at: createdAt,
});
