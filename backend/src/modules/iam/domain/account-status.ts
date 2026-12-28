import type { TokenDigest } from './token.js';

/** What an admin can set. Users deactivate their own account themselves. */
export const SETTABLE_STATUSES = ['active', 'suspended'] as const;
export type SettableStatus = (typeof SETTABLE_STATUSES)[number];

type Caller = {
  /** The stored hash that the caller's password was checked against. */
  checkedHash: string;
  currentSession: TokenDigest;
  requestId: string;
};
export type Deactivation = Caller & { userId: string };
export type StatusChange = Caller & {
  /** The admin who asks. Must not be the target. */
  actorId: string;
  targetId: string;
  status: SettableStatus;
  reason: string;
};

/**
 * An account that stops being active loses its sessions, roles, and pending
 * password reset and email change in the same transaction, which also records the
 * change in the audit log. An aborted signal must leave no later effect.
 */
export interface AccountStatusRepository {
  /** `session_ended` also covers a password that is no longer the one that was checked. */
  deactivate(
    deactivation: Deactivation,
    signal: AbortSignal,
  ): Promise<'done' | 'session_ended' | 'last_admin'>;
  /** Returns the target's email, and whether the status was a different one before. */
  change(
    change: StatusChange,
    signal: AbortSignal,
  ): Promise<
    | { email: string; changed: boolean }
    | 'session_ended'
    | 'not_admin'
    | 'user_not_found'
    | 'user_not_verified'
  >;
}

export interface AccountStatusNotifier {
  accountDeactivated(email: string, signal: AbortSignal): Promise<void>;
  accountSuspended(email: string, signal: AbortSignal): Promise<void>;
  accountRestored(email: string, signal: AbortSignal): Promise<void>;
}
