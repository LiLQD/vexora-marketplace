import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { rejectCrossOrigin } from '../../../../shared/http/cross-origin.js';
import { AuthenticateSession } from '../../application/authenticate-session.js';
import type { User } from '../../domain/user.js';
import { readSessionCookie } from './session-cookie.js';

export type Authenticated = Request & { user?: User };

/**
 * Requires a live session. Requests that can change something are also checked
 * for their origin, so protected routes cannot forget CSRF protection.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly authenticate: AuthenticateSession) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Authenticated>();
    if (request.method !== 'GET' && request.method !== 'HEAD') rejectCrossOrigin(request);
    const signal = AbortSignal.timeout(2_000);
    request.user = await this.authenticate.execute(readSessionCookie(request), signal);
    return true;
  }
}

/** The logged-in user of a route protected by SessionGuard. */
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): User => {
  const { user } = context.switchToHttp().getRequest<Authenticated>();
  if (!user) throw new Error('CurrentUser needs SessionGuard');
  return user;
});
