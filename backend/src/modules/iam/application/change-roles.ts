import { AppError } from '../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../domain/password.js';
import { isRole, type Role, type RoleRepository, ROLES } from '../domain/role.js';
import { tokenDigest } from '../domain/token.js';
import type { User, UserRepository } from '../domain/user.js';
import { checkCurrentPassword, sessionEnded } from './current-password.js';
import { isUuid } from './uuid.js';

type Input = {
  actor: User;
  sessionSecret: string;
  currentPassword: string;
  targetId: string;
  roles: readonly string[] | undefined;
  requestId: string;
};

export class ChangeRoles {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly roles: RoleRepository,
  ) {}

  /** Returns the roles that the target now has. */
  async execute(input: Input, signal: AbortSignal): Promise<Role[]> {
    const { actor, sessionSecret, currentPassword, targetId, requestId } = input;
    const roles = [...new Set(input.roles)].filter(isRole);
    const problem =
      input.roles === undefined
        ? 'is required'
        : !input.roles.every(isRole) && `must contain only: ${ROLES.join(', ')}`;
    const fields = {
      ...(currentPassword === '' && { current_password: 'is required' }),
      ...(problem && { roles: problem }),
    };
    if (Object.keys(fields).length > 0) {
      throw new AppError('validation', 'validation_failed', 'Invalid role fields', { fields });
    }

    const currentSession = tokenDigest(sessionSecret);
    if (!currentSession) throw sessionEnded();
    const checkedHash = await checkCurrentPassword(
      this.users,
      this.passwords,
      actor.id,
      currentPassword,
      signal,
    );
    if (!isUuid(targetId)) throw userNotFound();
    const change = { actorId: actor.id, checkedHash, currentSession, targetId, roles, requestId };
    const outcome = await this.roles.change(change, signal);
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'not_admin') throw adminRequired();
    if (outcome === 'user_not_found') throw userNotFound();
    if (outcome === 'user_not_verified') throw userNotVerified();
    if (outcome === 'last_admin') {
      throw new AppError('conflict', 'last_admin', 'The last admin cannot be removed');
    }
    return roles;
  }
}

export function adminRequired(): AppError {
  return new AppError('forbidden', 'admin_required', 'Only an admin can do this');
}

export function userNotFound(): AppError {
  return new AppError('not_found', 'user_not_found', 'User not found');
}

export function userNotVerified(): AppError {
  const message = 'This user has not verified their email yet';
  return new AppError('conflict', 'user_not_verified', message);
}
