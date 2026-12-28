import type { TokenDigest } from './token.js';

/** Accounts without a role are ordinary users. Seller roles belong to the vendor module. */
export const ROLES = ['admin'] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (name: string): name is Role => (ROLES as readonly string[]).includes(name);

export type RoleChange = {
  /** The admin who asks, with the stored hash that their password was checked against. */
  actorId: string;
  checkedHash: string;
  currentSession: TokenDigest;
  targetId: string;
  /** Replaces the roles that the target has. */
  roles: readonly Role[];
  requestId: string;
};

export type RoleChangeOutcome =
  | 'done'
  | 'session_ended'
  | 'not_admin'
  | 'user_not_found'
  | 'user_not_verified'
  | 'user_not_active'
  | 'last_admin';

/**
 * Changes run one at a time and are recorded in the audit log in the same
 * transaction. An aborted signal must leave no later effect.
 */
export interface RoleRepository {
  /** `session_ended` also covers a password that is no longer the one that was checked. */
  change(change: RoleChange, signal: AbortSignal): Promise<RoleChangeOutcome>;
  /** Makes an account admin while there is no active admin. */
  grantFirstAdmin(
    email: string,
    signal: AbortSignal,
  ): Promise<'done' | 'admin_exists' | 'user_not_found' | 'user_not_verified' | 'user_not_active'>;
}
