import type { User } from '../../domain/user.js';

/** The account fields that its owner may see. */
export const presentUser = (user: User) => ({
  id: user.id,
  email: user.email,
  display_name: user.displayName,
  status: user.status,
  roles: user.roles,
  created_at: user.createdAt.toISOString(),
});
