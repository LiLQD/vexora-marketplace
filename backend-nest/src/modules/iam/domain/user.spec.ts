import { describe, expect, it } from 'vitest';
import { isValidEmail, normalizeEmail, validateRegistration } from './user.js';

const PASSWORD = 'a unique long passphrase';
const host = `${`${'b'.repeat(61)}.`.repeat(3)}abc`; // 189 characters

describe('email rules', () => {
  it('normalizes case and surrounding whitespace only', () => {
    expect(normalizeEmail('  Buyer.Name+Tag@EXAMPLE.com \n')).toBe('buyer.name+tag@example.com');
  });

  it.each([
    'a@b.co',
    'buyer+tag@example.com',
    "!#$%&'*+-/=?^_`{|}~@example.com",
    `${'a'.repeat(64)}@${host}`, // 254 characters
    `a@${'b'.repeat(63)}.com`,
    'a@1-2.example',
  ])('accepts %s', (email) => expect(isValidEmail(email)).toBe(true));

  it.each([
    '',
    'plain',
    '@example.com',
    'a@',
    'a@b',
    'a@b@example.com',
    '.a@example.com',
    'a.@example.com',
    'a..b@example.com',
    'a b@example.com',
    'A@example.com',
    'a@-example.com',
    'a@example-.com',
    'a@example..com',
    'a@example.com.',
    'a@[127.0.0.1]',
    'ä@example.com',
    'a@exämple.com',
    'a@example.com\n',
    `${'a'.repeat(65)}@example.com`,
    `a@${'b'.repeat(64)}.com`,
    `${'a'.repeat(64)}@${host}d`,
  ])('rejects %j', (email) => expect(isValidEmail(email)).toBe(false));
});

describe('validateRegistration', () => {
  it.each<[string, string, string[]]>([
    ['15 characters', 'x'.repeat(15), []],
    ['15 emoji', '🔑'.repeat(15), []],
    ['128 emoji', '🔑'.repeat(128), []],
    ['spaces only', ' '.repeat(15), []],
    ['14 characters', 'x'.repeat(14), ['password']],
    ['14 emoji', '🔑'.repeat(14), ['password']],
    ['129 emoji', '🔑'.repeat(129), ['password']],
  ])('%s', (_name, password, invalid) => {
    expect(Object.keys(validateRegistration('buyer@example.com', password))).toEqual(invalid);
  });

  it('reports every invalid field', () => {
    expect(Object.keys(validateRegistration('bad', 'short'))).toEqual(['email', 'password']);
    expect(validateRegistration('buyer@example.com', PASSWORD)).toEqual({});
  });
});
