import { Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { AdminGuard, CurrentUser, type User } from '../../../iam/index.js';
import { ModerateReviews } from '../../application/moderate-reviews.js';
import { presentChange, presentModerated } from './review.presenter.js';

const soon = () => AbortSignal.timeout(2_000);

@Controller('api/v1/engagement/admin/reviews')
@UseGuards(AdminGuard)
export class ModerationController {
  private readonly changesByIp = new RateLimiter(30, 60_000);

  constructor(private readonly reviews: ModerateReviews) {}

  @Get()
  async listHidden(@Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const position = cursor === undefined || typeof cursor === 'string' ? cursor : '';
    const { items, nextCursor } = await this.reviews.listHidden(position, soon());
    return { reviews: items.map(presentModerated), next_cursor: nextCursor };
  }

  @Get(':id')
  async view(@Param('id') reviewId: string) {
    const { review, history } = await this.reviews.view(reviewId, soon());
    return { ...presentModerated(review), history: history.map(presentChange) };
  }

  @Put(':id/status')
  async changeStatus(
    @CurrentUser() admin: User,
    @Param('id') reviewId: string,
    @Req() request: Request,
  ) {
    const message = 'Too many review status changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { status = '', reason = '' } = await readJsonBody(request, {
      fields: ['status', 'reason'],
      limit: 8192, // Fits the longest reason even when every character is escaped.
      expected: 'Expected one JSON object with string status and reason fields',
    });
    const requestId = request.id as string; // Always set by request-id.ts.
    const change = { actorId: admin.id, reviewId, status, reason, requestId };
    return presentModerated(await this.reviews.changeStatus(change, soon()));
  }
}
