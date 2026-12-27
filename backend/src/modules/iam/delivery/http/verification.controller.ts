import { createHash } from 'node:crypto';
import { Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AppError } from '../../../../shared/errors/app-error.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ConfirmVerification } from '../../application/confirm-verification.js';
import {
  RequestVerification,
  VerificationFailure,
} from '../../application/request-verification.js';
import { isValidEmail, normalizeEmail } from '../../domain/user.js';
import { ResponsePadding } from './response-padding.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam/email-verifications')
export class VerificationController {
  private readonly requestsByIp = new RateLimiter(10, 60_000);
  private readonly requestsByEmail = new RateLimiter(5, 60 * 60_000);
  private readonly confirmationsByIp = new RateLimiter(20, 60_000);

  constructor(
    private readonly requestVerification: RequestVerification,
    private readonly confirmVerification: ConfirmVerification,
    private readonly padding: ResponsePadding,
    private readonly logger: PinoLogger,
  ) {}

  /** Answers identically for every account state and delivery outcome. */
  @Post()
  @HttpCode(202)
  async request(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    limit(this.requestsByIp, request.socket.remoteAddress ?? '');
    const input = await readJsonBody(request, {
      fields: ['email'],
      limit: 1024,
      expected: 'Expected one JSON object with a string email field',
    });
    const email = normalizeEmail(input.email ?? '');
    if (!isValidEmail(email)) {
      throw new AppError('validation', 'validation_failed', 'Invalid verification fields', {
        fields: { email: 'must be a conventional ASCII email address' },
      });
    }
    // Hashed, so the limiter's memory holds no email addresses.
    limit(this.requestsByEmail, createHash('sha256').update(email).digest('base64'));

    const disconnected = new AbortController();
    response.once('close', () => disconnected.abort());
    await this.padding.run(() => this.attempt(email), disconnected.signal);
    return { message: 'If this account is eligible, a verification email will be sent' };
  }

  @Post('confirm')
  @HttpCode(200)
  async confirm(@Req() request: Request) {
    limit(this.confirmationsByIp, request.socket.remoteAddress ?? '');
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

  private async attempt(email: string): Promise<void> {
    try {
      await this.requestVerification.execute(email, AbortSignal.timeout(TIME_LIMIT_MS));
    } catch (error) {
      const stage = error instanceof VerificationFailure ? error.stage : 'other';
      this.logger.warn({ stage }, 'Email verification request could not complete');
    }
  }
}

function limit(limiter: RateLimiter, key: string): void {
  if (limiter.allow(key)) return;
  const message = 'Too many verification attempts; retry later';
  throw new AppError('throttled', 'rate_limited', message);
}
