import { createHash, randomBytes } from 'node:crypto';

/** SHA-256 of an encoded token. Only the digest is ever stored. */
export type TokenDigest = Buffer;

const digestOf = (token: string): TokenDigest => createHash('sha256').update(token).digest();

/** A secret of 32 random bytes, used for email verification and sessions. */
export function newToken(): { token: string; digest: TokenDigest } {
  const token = randomBytes(32).toString('base64url');
  return { token, digest: digestOf(token) };
}

/** Returns undefined unless the token is the canonical encoding of 32 bytes. */
export function tokenDigest(token: string): TokenDigest | undefined {
  const bytes = Buffer.from(token, 'base64url');
  // Decoding ignores invalid characters and spare bits, so compare the round trip.
  if (bytes.length !== 32 || bytes.toString('base64url') !== token) return undefined;
  return digestOf(token);
}
