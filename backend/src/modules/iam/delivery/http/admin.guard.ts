import { type ExecutionContext, Injectable } from '@nestjs/common';
import { adminRequired } from '../../application/change-roles.js';
import { type Authenticated, SessionGuard } from './session.guard.js';

/** Requires a live session of an admin. Roles are read on every request, so changes apply at once. */
@Injectable()
export class AdminGuard extends SessionGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    await super.canActivate(context);
    const { user } = context.switchToHttp().getRequest<Authenticated>();
    if (!user?.roles.includes('admin')) throw adminRequired();
    return true;
  }
}
