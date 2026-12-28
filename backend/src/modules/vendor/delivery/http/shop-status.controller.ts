import { Controller, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { AdminGuard, CurrentUser, type User } from '../../../iam/index.js';
import { ChangeShopStatus } from '../../application/change-shop-status.js';
import { presentReviewedShop } from './shop.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/vendor/admin/shops/:id/status')
@UseGuards(AdminGuard)
export class ShopStatusController {
  private readonly changesByIp = new RateLimiter(30, 60_000);

  constructor(
    private readonly changeStatus: ChangeShopStatus,
    private readonly logger: PinoLogger,
  ) {}

  @Put()
  async change(@CurrentUser() admin: User, @Param('id') shopId: string, @Req() request: Request) {
    const message = 'Too many shop status changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['status', 'reason', 'version'],
      limit: 8192, // Fits the longest reason even when every character is escaped.
      expected: 'Expected one JSON object with string status, reason, and version fields',
    });
    const change = {
      actorId: admin.id,
      shopId,
      status: input.status ?? '',
      reason: input.reason ?? '',
      version: input.version ?? '',
      requestId: request.id as string, // Always set by request-id.ts.
    };
    const { shop, notified } = await this.changeStatus.execute(
      change,
      AbortSignal.timeout(TIME_LIMIT_MS),
    );
    if (!notified) this.logger.warn('Shop status notification could not be sent');
    return presentReviewedShop(shop);
  }
}
