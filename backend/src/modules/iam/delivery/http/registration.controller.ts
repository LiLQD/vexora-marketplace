import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AppError } from '../../../../shared/errors/app-error.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { RegisterUser } from '../../application/register-user.js';
import { presentUser } from './user.presenter.js';

@Controller('api/v1/iam/registrations')
export class RegistrationController {
  private readonly attempts = new RateLimiter(5, 60_000);

  constructor(private readonly registerUser: RegisterUser) {}

  @Post()
  @HttpCode(201)
  async register(@Req() request: Request) {
    // The peer address only: forwarded headers are untrusted.
    if (!this.attempts.allow(request.socket.remoteAddress ?? '')) {
      const message = 'Too many registration attempts; retry later';
      throw new AppError('throttled', 'rate_limited', message);
    }
    const input = await readJsonBody(request, {
      fields: ['email'],
      limit: 4096,
      expected: 'Expected one JSON object with a string email field',
    });
    const user = await this.registerUser.execute(input.email ?? '');
    return presentUser(user);
  }
}
