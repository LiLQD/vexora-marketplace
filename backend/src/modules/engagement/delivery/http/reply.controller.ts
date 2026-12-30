import { Controller, Delete, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { AnswerReview } from '../../application/answer-review.js';
import { presentReply } from './review.presenter.js';

const soon = () => AbortSignal.timeout(2_000);

/** What the logged-in seller answers below a review. */
@Controller('api/v1/engagement/seller/reviews/:id/reply')
@UseGuards(SessionGuard)
export class ReplyController {
  private readonly changesByIp = new RateLimiter(30, 60_000);

  constructor(private readonly answers: AnswerReview) {}

  @Put()
  async save(@CurrentUser() user: User, @Param('id') reviewId: string, @Req() request: Request) {
    this.limitChanges(request);
    const { text = '' } = await readJsonBody(request, {
      fields: ['text'],
      limit: 16_384, // Fits the longest reply even when every character is escaped.
      expected: 'Expected one JSON object with a string text field',
    });
    return presentReply(await this.answers.save(user.id, reviewId, text, soon()));
  }

  @Delete()
  @HttpCode(204)
  async remove(@CurrentUser() user: User, @Param('id') reviewId: string, @Req() request: Request) {
    this.limitChanges(request);
    await this.answers.remove(user.id, reviewId, soon());
  }

  private limitChanges(request: Request): void {
    const message = 'Too many reply changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
  }
}
