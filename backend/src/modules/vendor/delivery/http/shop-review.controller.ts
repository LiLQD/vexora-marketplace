import { Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { AdminGuard, CurrentUser, type User } from '../../../iam/index.js';
import { ListShops } from '../../application/list-shops.js';
import { ReviewShop } from '../../application/review-shop.js';
import { presentReviewedShop } from './shop.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/vendor/admin/shops')
@UseGuards(AdminGuard)
export class ShopReviewController {
  private readonly reviewsByIp = new RateLimiter(30, 60_000);

  constructor(
    private readonly listShops: ListShops,
    private readonly reviewShop: ReviewShop,
    private readonly logger: PinoLogger,
  ) {}

  @Get()
  async list(@Query('status') status: unknown, @Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const input = {
      status: status === undefined ? 'pending' : textOf(status),
      cursor: cursor === undefined ? undefined : textOf(cursor),
    };
    const page = await this.listShops.execute(input, AbortSignal.timeout(TIME_LIMIT_MS));
    return { shops: page.shops.map(presentReviewedShop), next_cursor: page.nextCursor };
  }

  @Put(':id/review')
  async review(@CurrentUser() admin: User, @Param('id') shopId: string, @Req() request: Request) {
    const message = 'Too many shop reviews; retry later';
    this.reviewsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['decision', 'reason', 'version'],
      limit: 8192, // Fits the longest reason even when every character is escaped.
      expected: 'Expected one JSON object with string decision, reason, and version fields',
    });
    const review = {
      reviewerId: admin.id,
      shopId,
      decision: input.decision ?? '',
      reason: input.reason ?? '',
      version: input.version ?? '',
      requestId: request.id as string, // Always set by request-id.ts.
    };
    const { shop, notified } = await this.reviewShop.execute(
      review,
      AbortSignal.timeout(TIME_LIMIT_MS),
    );
    if (!notified) this.logger.warn('Shop review notification could not be sent');
    return presentReviewedShop(shop);
  }
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
