import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import type { PinoLogger } from 'nestjs-pino';
import { AppError } from '../../../../shared/errors/app-error.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import {
  EmailTokenFailure,
  type RequestEmailToken,
} from '../../application/request-email-token.js';
import { isValidEmail, normalizeEmail } from '../../domain/user.js';
import { ResponsePadding } from './response-padding.js';

const TIME_LIMIT_MS = 2_000;

/**
 * Handles requests for an emailed token. Completes identically for every
 * account state and delivery outcome. Each instance has its own limits.
 */
export class EmailTokenRequests {
  private readonly byIp = new RateLimiter(10, 60_000);
  private readonly byEmail = new RateLimiter(5, 60 * 60_000);
  private readonly padding: ResponsePadding;

  constructor(
    private readonly requestToken: RequestEmailToken,
    private readonly logger: PinoLogger,
    private readonly texts: { busyCode: string; throttled: string; failed: string },
  ) {
    const { busyCode } = texts;
    this.padding = new ResponsePadding({ floorMs: 3_000, jitterMs: 250, maxActive: 16, busyCode });
  }

  async handle(request: Request, response: Response): Promise<void> {
    this.byIp.enforce(request.socket.remoteAddress ?? '', this.texts.throttled);
    const input = await readJsonBody(request, {
      fields: ['email'],
      limit: 1024,
      expected: 'Expected one JSON object with a string email field',
    });
    const email = normalizeEmail(input.email ?? '');
    if (!isValidEmail(email)) {
      throw new AppError('validation', 'validation_failed', 'Invalid email address', {
        fields: { email: 'must be a conventional ASCII email address' },
      });
    }
    // Hashed, so the limiter's memory holds no email addresses.
    const key = createHash('sha256').update(email).digest('base64');
    this.byEmail.enforce(key, this.texts.throttled);

    const disconnected = new AbortController();
    response.once('close', () => disconnected.abort());
    await this.padding.run(() => this.attempt(email), disconnected.signal);
  }

  private async attempt(email: string): Promise<void> {
    try {
      await this.requestToken.execute(email, AbortSignal.timeout(TIME_LIMIT_MS));
    } catch (error) {
      const stage = error instanceof EmailTokenFailure ? error.stage : 'other';
      this.logger.warn({ stage }, this.texts.failed);
    }
  }
}
