import { Controller, Delete, Get, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { ManageOwnReview } from '../../application/manage-own-review.js';
import { presentOwn } from './review.presenter.js';

const soon = () => AbortSignal.timeout(2_000);

/** What the logged-in user wrote about a product. */
@Controller('api/v1/engagement/reviews/:productId')
@UseGuards(SessionGuard)
export class OwnReviewController {
  private readonly changesByIp = new RateLimiter(30, 60_000);

  constructor(private readonly reviews: ManageOwnReview) {}

  @Put()
  async save(
    @CurrentUser() user: User,
    @Param('productId') productId: string,
    @Req() request: Request,
  ) {
    this.limitChanges(request);
    const { rating, text } = await readJsonBody(request, {
      fields: ['text'],
      integers: ['rating'],
      limit: 16_384,
      expected: 'Expected one JSON object with a whole number rating and an optional text',
    });
    return presentOwn(await this.reviews.save(user.id, productId, { rating, text }, soon()));
  }

  @Get()
  async find(@CurrentUser() user: User, @Param('productId') productId: string) {
    return presentOwn(await this.reviews.find(user.id, productId, soon()));
  }

  @Delete()
  @HttpCode(204)
  async remove(
    @CurrentUser() user: User,
    @Param('productId') productId: string,
    @Req() request: Request,
  ) {
    this.limitChanges(request);
    await this.reviews.remove(user.id, productId, soon());
  }

  private limitChanges(request: Request): void {
    const message = 'Too many review changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
  }
}
