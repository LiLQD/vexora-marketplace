import type { Role } from './role.js';

export type User = {
  id: string;
  /** Canonical: trimmed and lowercase. */
  email: string;
  /** Null until the user chooses one. */
  displayName: string | null;
  status: string;
  roles: Role[];
  createdAt: Date;
};

/** The hash is null until the email is verified. */
export type Account = { user: User; passwordHash: string | null };

export interface UserRepository {
  create(email: string): Promise<User>;
  findByEmail(email: string, signal: AbortSignal): Promise<Account | undefined>;
  findById(id: string, signal: AbortSignal): Promise<Account | undefined>;
}

export interface ActiveUserRepository {
  /** Returns the IDs of the active ones of these users. */
  findActive(ids: readonly string[], signal: AbortSignal): Promise<string[]>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Accepts canonical, conventional ASCII addresses only. */
export function isValidEmail(email: string): boolean {
  if (email.length > 254) return false;
  const [local, host, ...rest] = email.split('@');
  if (local === undefined || host === undefined || rest.length > 0) return false;
  if (!/^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]{1,64}$/.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = host.split('.');
  return (
    labels.length >= 2 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  );
}
