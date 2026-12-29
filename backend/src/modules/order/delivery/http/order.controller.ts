import { Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { CancelOrder } from '../../application/cancel-order.js';
import { ConfirmReceipt } from '../../application/confirm-receipt.js';
import { PlaceOrder } from '../../application/place-order.js';
import { ViewOrders } from '../../application/view-orders.js';
import { present, summarize } from './order.presenter.js';

const soon = () => AbortSignal.timeout(2_000);

/** The orders of the logged-in user. */
@Controller('api/v1/orders')
@UseGuards(SessionGuard)
export class OrderController {
  private readonly checkoutsByIp = new RateLimiter(20, 60_000);
  private readonly cancellationsByIp = new RateLimiter(60, 60_000);
  private readonly receiptsByIp = new RateLimiter(60, 60_000);

  constructor(
    private readonly checkout: PlaceOrder,
    private readonly orders: ViewOrders,
    private readonly cancellation: CancelOrder,
    private readonly receipt: ConfirmReceipt,
  ) {}

  @Post()
  async place(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many orders; retry later';
    this.checkoutsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const body = await readJsonBody(request, {
      fields: ['shop', 'recipient_name', 'phone', 'address'],
      integers: ['expected_total'],
      limit: 8192,
      expected:
        'Expected one JSON object with text fields shop, recipient_name, phone, and address, and a whole number expected_total',
    });
    const input = {
      key: request.get('idempotency-key'),
      shop: body.shop,
      recipientName: body.recipient_name,
      phone: body.phone,
      address: body.address,
      expectedTotal: body.expected_total,
    };
    // Checkout asks four modules one after another, so it gets more time than other requests.
    return present(await this.checkout.place(user.id, input, AbortSignal.timeout(5_000)));
  }

  @Get()
  async list(@CurrentUser() user: User, @Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const position = cursor === undefined || typeof cursor === 'string' ? cursor : '';
    const { items, nextCursor } = await this.orders.list(user.id, position, soon());
    return { orders: items.map(summarize), next_cursor: nextCursor };
  }

  @Get(':id')
  async find(@CurrentUser() user: User, @Param('id') id: string) {
    return present(await this.orders.find(user.id, id, soon()));
  }

  @Post(':id/cancellation')
  @HttpCode(200)
  async cancel(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    const message = 'Too many cancellations; retry later';
    this.cancellationsByIp.enforce(request.socket.remoteAddress ?? '', message);
    return present(await this.cancellation.cancel(user.id, id, soon()));
  }

  @Post(':id/receipt')
  @HttpCode(200)
  async confirmReceipt(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Req() request: Request,
  ) {
    const message = 'Too many confirmations; retry later';
    this.receiptsByIp.enforce(request.socket.remoteAddress ?? '', message);
    return present(await this.receipt.confirm(user.id, id, soon()));
  }
}
