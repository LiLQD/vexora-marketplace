import { Controller, HttpCode, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AppError } from '../../../../shared/errors/app-error.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ChangePassword } from '../../application/change-password.js';
import { ConfirmPasswordReset } from '../../application/confirm-password-reset.js';
import { RequestPasswordReset } from '../../application/request-email-token.js';
import type { User } from '../../domain/user.js';
import { EmailTokenRequests } from './email-token-requests.js';
import { LoginAttempts } from './login-attempts.js';
import { readSessionCookie, setSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

const TIME_LIMIT_MS = 2_000;
const THROTTLED = 'Too many password attempts; retry later';

@Controller('api/v1/iam')
export class PasswordController {
  private readonly resetRequests: EmailTokenRequests;
  private readonly confirmationsByIp = new RateLimiter(20, 60_000);
  private readonly changesByIp = new RateLimiter(10, 60_000);
  // Someone using a stolen session must not be able to guess the password.
  private readonly guessesByUser = new RateLimiter(5, 15 * 60_000);

  constructor(
    requestReset: RequestPasswordReset,
    private readonly confirmReset: ConfirmPasswordReset,
    private readonly changePassword: ChangePassword,
    private readonly loginAttempts: LoginAttempts,
    private readonly logger: PinoLogger,
  ) {
    this.resetRequests = new EmailTokenRequests(requestReset, logger, {
      busyCode: 'password_reset_busy',
      throttled: THROTTLED,
      failed: 'Password reset request could not complete',
    });
  }

  /** Answers identically for every account state and delivery outcome. */
  @Post('password-resets')
  @HttpCode(202)
  async requestToken(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.resetRequests.handle(request, response);
    return { message: 'If this account is verified, a password reset email will be sent' };
  }

  @Post('password-resets/confirm')
  @HttpCode(200)
  async confirm(@Req() request: Request) {
    const ip = request.socket.remoteAddress ?? '';
    this.confirmationsByIp.enforce(ip, THROTTLED);
    const input = await readJsonBody(request, {
      fields: ['token', 'password'],
      limit: 4096, // Fits a 128-character password even when every character is escaped.
      expected: 'Expected one JSON object with string token and password fields',
    });
    const { email, notified } = await this.confirmReset.execute(
      input.token ?? '',
      input.password ?? '',
      AbortSignal.timeout(TIME_LIMIT_MS),
    );
    // Otherwise wrong guesses made before the reset would still block the next login.
    this.loginAttempts.forgetGuesses(ip, email);
    this.report(notified);
    return { message: 'Password reset' };
  }

  @Put('me/password')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async change(
    @CurrentUser() user: User,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', THROTTLED);
    const input = await readJsonBody(request, {
      fields: ['current_password', 'new_password'],
      limit: 4096, // Fits two 128-character passwords even when every character is escaped.
      expected: 'Expected one JSON object with string current_password and new_password fields',
    });
    const change = {
      user,
      sessionSecret: readSessionCookie(request),
      currentPassword: input.current_password ?? '',
      newPassword: input.new_password ?? '',
    };
    this.guessesByUser.enforce(user.id, THROTTLED);
    const { secret, notified } = await this.changePassword
      .execute(change, AbortSignal.timeout(TIME_LIMIT_MS))
      .catch((error: unknown) => {
        // Counted up front to bound parallel guesses, but only a wrong password is a guess.
        const wrong = error instanceof AppError && error.code === 'incorrect_password';
        if (!wrong) this.guessesByUser.undo(user.id);
        throw error;
      });
    this.guessesByUser.reset(user.id);
    this.report(notified);
    setSessionCookie(response, secret);
  }

  private report(notified: boolean): void {
    if (!notified) this.logger.warn('Password change notification could not be sent');
  }
}
