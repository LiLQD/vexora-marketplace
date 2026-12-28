// Everything that other modules may use from IAM. Lint rejects any other import.
export { IamModule } from './iam.module.js';
export { CurrentUser, SessionGuard } from './delivery/http/session.guard.js';
export type { User } from './domain/user.js';
