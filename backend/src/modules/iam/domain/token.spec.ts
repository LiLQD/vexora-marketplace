import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newToken, tokenDigest } from './token.js';

describe('tokens', () => {
  it('are random, 43 characters long, and digest to SHA-256 of their text', () => {
    const { token, digest } = newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(digest).toEqual(createHash('sha256').update(token).digest());
    expect(tokenDigest(token)).toEqual(digest);
    expect(newToken().token).not.toBe(token);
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
    expect(tokenDigest(zeros)).toBeDefined();
    expect(tokenDigest(token)).toBeUndefined();
  });
});
