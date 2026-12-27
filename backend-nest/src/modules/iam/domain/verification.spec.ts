import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newVerificationToken, verificationDigest } from './verification.js';

describe('verification tokens', () => {
  it('are random, 43 characters long, and digest to SHA-256 of their text', () => {
    const { token, digest } = newVerificationToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(digest).toEqual(createHash('sha256').update(token).digest());
    expect(verificationDigest(token)).toEqual(digest);
    expect(newVerificationToken().token).not.toBe(token);
  });

  const zeros = 'A'.repeat(43); // 32 zero bytes
  it.each([
    '',
    'invalid',
    zeros.slice(1),
    `${zeros}A`,
    `${zeros}=`,
    `${zeros.slice(1)}B`, // Spare bits set
    `${zeros.slice(1)}+`,
    `${zeros} `,
    `${zeros.slice(0, 20)}\n${zeros.slice(20)}`,
  ])('reject %j', (token) => {
    expect(verificationDigest(zeros)).toBeDefined();
    expect(verificationDigest(token)).toBeUndefined();
  });
});
