import { createHash } from 'node:crypto';
import { Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AppError } from '../../../../shared/errors/app-error.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ConfirmEmailChange } from '../../application/confirm-email-change.js';
import { RequestEmailChange } from '../../application/request-email-change.js';
import { normalizeEmail, type User } from '../../domain/user.js';
import { PasswordGuesses } from './password-guesses.js';
import { readSessionCookie, setSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';
import { readUserAgent } from './user-agent.js';
import { presentUser } from './user.presenter.js';

const TIME_LIMIT_MS = 2_000;
const HOUR_MS = 60 * 60_000;
const THROTTLED = 'Too many email change attempts; retry later';

@Controller('api/v1/iam/me/email-changes')
@UseGuards(SessionGuard)
export class EmailChangeController {
  private readonly requestsByIp = new RateLimiter(10, 60_000);
  private readonly confirmationsByIp = new RateLimiter(20, 60_000);
  // These count emails, so nobody can flood a mailbox through this API.
  private readonly emailsByUser = new RateLimiter(5, HOUR_MS);
  private readonly emailsByTarget = new RateLimiter(5, HOUR_MS);

  constructor(
    private readonly requestChange: RequestEmailChange,
    private readonly confirmChange: ConfirmEmailChange,
    private readonly guesses: PasswordGuesses,
    private readonly logger: PinoLogger,
  ) {}

  @Post()
  @HttpCode(202)
  async request(@CurrentUser() user: User, @Req() request: Request) {
    this.requestsByIp.enforce(request.socket.remoteAddress ?? '', THROTTLED);
    const input = await readJsonBody(request, {
      fields: ['new_email', 'current_password'],
      limit: 4096, // Fits a 128-character password even when every character is escaped.
      expected: 'Expected one JSON object with string new_email and current_password fields',
    });
    const change = {
      user,
      sessionSecret: readSessionCookie(request),
      newEmail: normalizeEmail(input.new_email ?? ''),
      currentPassword: input.current_password ?? '',
    };
    const { notified, recorded } = await this.limitEmails(user.id, change.newEmail, () =>
      this.guesses.limit(user.id, () =>
        this.requestChange.execute(change, AbortSignal.timeout(TIME_LIMIT_MS)),
      ),
    );
    if (!recorded) this.logger.warn('Email change token delivery could not be recorded');
    this.report(notified);
    return { message: 'A confirmation email was sent to the new address' };
  }

  @Post('confirm')
  @HttpCode(200)
  async confirm(
    @CurrentUser() user: User,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.confirmationsByIp.enforce(request.socket.remoteAddress ?? '', THROTTLED);
    const input = await readJsonBody(request, {
      fields: ['token'],
      limit: 1024,
      expected: 'Expected one JSON object with a string token field',
    });
    const confirmation = {
      userId: user.id,
      sessionSecret: readSessionCookie(request),
      userAgent: readUserAgent(request),
      token: input.token ?? '',
    };
    const changed = await this.confirmChange.execute(
      confirmation,
      AbortSignal.timeout(TIME_LIMIT_MS),
    );
    this.report(changed.notified);
    setSessionCookie(response, changed.secret);
    return presentUser(changed.user);
  }

  private async limitEmails<T>(userId: string, target: string, work: () => Promise<T>) {
    // Hashed, so the limiter's memory holds no email addresses.
    const key = createHash('sha256').update(target).digest('base64');
    this.emailsByUser.enforce(userId, THROTTLED);
    this.emailsByTarget.enforce(key, THROTTLED);
    try {
      return await work();
    } catch (error) {
      // Counted up front to bound parallel requests. Refused ones sent no email;
      // a failed delivery may have.
      const sent = error instanceof AppError && error.code === 'email_unavailable';
      if (!sent) {
        this.emailsByUser.undo(userId);
        this.emailsByTarget.undo(key);
      }
      throw error;
    }
  }

  private report(notified: boolean): void {
    if (!notified) this.logger.warn('Email change notification could not be sent');
  }
}
