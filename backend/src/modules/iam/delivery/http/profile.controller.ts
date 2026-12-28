import { Controller, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { UpdateProfile } from '../../application/update-profile.js';
import type { User } from '../../domain/user.js';
import { CurrentUser, SessionGuard } from './session.guard.js';
import { presentUser } from './user.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam/me')
@UseGuards(SessionGuard)
export class ProfileController {
  private readonly updatesByIp = new RateLimiter(20, 60_000);

  constructor(private readonly updateProfile: UpdateProfile) {}

  @Patch()
  async update(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many profile updates; retry later';
    this.updatesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['display_name'],
      limit: 1024, // Fits 50 characters even when every one is escaped.
      expected: 'Expected one JSON object with a string display_name field',
    });
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    return presentUser(await this.updateProfile.execute(user.id, input.display_name, signal));
  }
}
