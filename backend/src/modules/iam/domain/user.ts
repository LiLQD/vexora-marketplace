export type User = {
  id: string;
  /** Canonical: trimmed and lowercase. */
  email: string;
  status: string;
  createdAt: Date;
};

export interface UserRepository {
  create(email: string, passwordHash: string): Promise<User>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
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

/** Counts code points: String.length would count most emoji twice. */
function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** Passwords are never trimmed or normalized. Returns a message per invalid field. */
export function validateRegistration(email: string, password: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!isValidEmail(email)) {
    fields.email = 'must be a conventional ASCII email address of at most 254 bytes';
  }
  const length = codePoints(password);
  if (length < 15 || length > 128) {
    fields.password = 'must contain between 15 and 128 Unicode characters';
  }
  return fields;
}
