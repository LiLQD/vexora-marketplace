import { Controller, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ChangeRoles } from '../../application/change-roles.js';
import type { User } from '../../domain/user.js';
import { AdminGuard } from './admin.guard.js';
import { PasswordGuesses } from './password-guesses.js';
import { readSessionCookie } from './session-cookie.js';
import { CurrentUser } from './session.guard.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam/admin/users/:id/roles')
@UseGuards(AdminGuard)
export class RoleController {
  private readonly changesByIp = new RateLimiter(20, 60_000);

  constructor(
    private readonly changeRoles: ChangeRoles,
    private readonly guesses: PasswordGuesses,
  ) {}

  @Put()
  async change(@CurrentUser() actor: User, @Param('id') targetId: string, @Req() request: Request) {
    const message = 'Too many role changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: ['current_password'],
      lists: ['roles'],
      limit: 4096, // Fits a 128-character password even when every character is escaped.
      expected: 'Expected one JSON object with a roles list and a string current_password field',
    });
    const change = {
      actor,
      sessionSecret: readSessionCookie(request),
      currentPassword: input.current_password ?? '',
      targetId,
      roles: input.roles,
      requestId: request.id as string, // Always set by request-id.ts.
    };
    const roles = await this.guesses.limit(actor.id, () =>
      this.changeRoles.execute(change, AbortSignal.timeout(TIME_LIMIT_MS)),
    );
    return { id: targetId.toLowerCase(), roles };
  }
}
