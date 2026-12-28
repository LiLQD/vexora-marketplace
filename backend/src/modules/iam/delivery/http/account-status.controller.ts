import { Controller, HttpCode, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ChangeAccountStatus } from '../../application/change-account-status.js';
import { DeactivateAccount } from '../../application/deactivate-account.js';
import type { User } from '../../domain/user.js';
import { AdminGuard } from './admin.guard.js';
import { PasswordGuesses } from './password-guesses.js';
import { clearSessionCookie, readSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

const TIME_LIMIT_MS = 2_000;
const BODY_LIMIT = 8192; // Fits the longest password and reason even when fully escaped.

@Controller('api/v1/iam')
export class AccountStatusController {
  private readonly deactivationsByIp = new RateLimiter(10, 60_000);
  private readonly changesByIp = new RateLimiter(20, 60_000);

  constructor(
    private readonly deactivateAccount: DeactivateAccount,
    private readonly changeStatus: ChangeAccountStatus,
    private readonly guesses: PasswordGuesses,
    private readonly logger: PinoLogger,
  ) {}

  @Post('me/deactivation')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async deactivate(
    @CurrentUser() user: User,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const message = 'Too many deactivation attempts; retry later';
    this.deactivationsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['current_password'],
      limit: BODY_LIMIT,
      expected: 'Expected one JSON object with a string current_password field',
    });
    const deactivation = {
      user,
      sessionSecret: readSessionCookie(request),
      currentPassword: input.current_password ?? '',
      requestId: request.id as string, // Always set by request-id.ts.
    };
    const { notified } = await this.guesses.limit(user.id, () =>
      this.deactivateAccount.execute(deactivation, AbortSignal.timeout(TIME_LIMIT_MS)),
    );
    this.report(notified);
    clearSessionCookie(response);
  }

  @Put('admin/users/:id/status')
  @UseGuards(AdminGuard)
  async change(@CurrentUser() actor: User, @Param('id') targetId: string, @Req() request: Request) {
    const message = 'Too many status changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['status', 'reason', 'current_password'],
      limit: BODY_LIMIT,
      expected: 'Expected one JSON object with string status, reason, and current_password fields',
    });
    const change = {
      actor,
      sessionSecret: readSessionCookie(request),
      currentPassword: input.current_password ?? '',
      targetId,
      status: input.status ?? '',
      reason: input.reason ?? '',
      requestId: request.id as string,
    };
    const { status, notified } = await this.guesses.limit(actor.id, () =>
      this.changeStatus.execute(change, AbortSignal.timeout(TIME_LIMIT_MS)),
    );
    this.report(notified);
    return { id: targetId.toLowerCase(), status };
  }

  private report(notified: boolean): void {
    if (!notified) this.logger.warn('Account status notification could not be sent');
  }
}
