import { Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { FulfilOrders } from '../../application/fulfil-orders.js';
import { presentForShop, summarizeForShop } from './order.presenter.js';

const soon = () => AbortSignal.timeout(2_000);
// A repeated parameter arrives as a list, and is refused like any other unknown value.
const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

/** The paid orders of the logged-in seller's shop. */
@Controller('api/v1/shop-orders')
@UseGuards(SessionGuard)
export class ShopOrderController {
  private readonly statusChangesByIp = new RateLimiter(60, 60_000);

  constructor(private readonly orders: FulfilOrders) {}

  @Get()
  async list(
    @CurrentUser() user: User,
    @Query('status') status: unknown,
    @Query('cursor') cursor: unknown,
  ) {
    const input = {
      status: status === undefined ? 'confirmed' : textOf(status),
      cursor: cursor === undefined ? undefined : textOf(cursor),
    };
    const { items, nextCursor } = await this.orders.list(user.id, input, soon());
    return { orders: items.map(summarizeForShop), next_cursor: nextCursor };
  }

  @Get(':id')
  async find(@CurrentUser() user: User, @Param('id') id: string) {
    return presentForShop(await this.orders.find(user.id, id, soon()));
  }

  @Put(':id/status')
  async setStatus(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    const message = 'Too many order status changes; retry later';
    this.statusChangesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { status = '' } = await readJsonBody(request, {
      fields: ['status'],
      limit: 1024,
      expected: 'Expected one JSON object with a string status field',
    });
    return presentForShop(await this.orders.setStatus(user.id, id, status, soon()));
  }
}
