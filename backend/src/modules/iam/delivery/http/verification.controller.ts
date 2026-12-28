import { Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ConfirmVerification } from '../../application/confirm-verification.js';
import { RequestVerification } from '../../application/request-email-token.js';
import { EmailTokenRequests } from './email-token-requests.js';

const TIME_LIMIT_MS = 2_000;
const THROTTLED = 'Too many verification attempts; retry later';

@Controller('api/v1/iam/email-verifications')
export class VerificationController {
  private readonly requests: EmailTokenRequests;
  private readonly confirmationsByIp = new RateLimiter(20, 60_000);

  constructor(
    requestVerification: RequestVerification,
    private readonly confirmVerification: ConfirmVerification,
    logger: PinoLogger,
  ) {
    this.requests = new EmailTokenRequests(requestVerification, logger, {
      busyCode: 'verification_busy',
      throttled: THROTTLED,
      failed: 'Email verification request could not complete',
    });
  }

  /** Answers identically for every account state and delivery outcome. */
  @Post()
  @HttpCode(202)
  async request(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.requests.handle(request, response);
    return { message: 'If this account is eligible, a verification email will be sent' };
  }

  @Post('confirm')
  @HttpCode(200)
  async confirm(@Req() request: Request) {
    this.confirmationsByIp.enforce(request.socket.remoteAddress ?? '', THROTTLED);
    const input = await readJsonBody(request, {
      fields: ['token', 'password'],
      limit: 4096, // Fits a 128-character password even when every character is escaped.
      expected: 'Expected one JSON object with string token and password fields',
    });
    await this.confirmVerification.execute(
      input.token ?? '',
      input.password ?? '',
      AbortSignal.timeout(TIME_LIMIT_MS),
    );
    return { message: 'Email verified' };
  }
}
