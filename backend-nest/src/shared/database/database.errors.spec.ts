import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import { isUnavailable, translateDatabaseError } from './database.errors.js';

const sqlState = (code: string) =>
  Object.assign(new DatabaseError('server error', 1, 'error'), { code });
const refused = Object.assign(new Error('connect ECONNREFUSED'), { syscall: 'connect' });

describe('isUnavailable', () => {
  it.each<[string, unknown, boolean]>([
    ['connection exception', sqlState('08006'), true],
    ['too many connections', sqlState('53300'), true],
    ['statement timeout', sqlState('57014'), true],
    ['shutdown', sqlState('57P01'), true],
    ['starting up', sqlState('57P03'), true],
    ['refused connection', refused, true],
    ['refused on every address', new AggregateError([refused, refused]), true],
    ['pool timeout', new Error('timeout exceeded when trying to connect'), true],
    ['lost connection', new Error('Connection terminated unexpectedly'), true],
    ['unresponsive server', new Error('Query read timeout'), true],
    ['deadline', new DOMException('timed out', 'TimeoutError'), true],
    ['check violation', sqlState('23514'), false],
    ['raised exception', sqlState('P0001'), false],
    ['programming error', new TypeError('x is not a function'), false],
    ['non-error', 'text', false],
  ])('%s', (_name, error, expected) => {
    expect(isUnavailable(error)).toBe(expected);
  });
});

describe('translateDatabaseError', () => {
  it.each([
    ['unavailable', sqlState('57P01')],
    ['unexpected', sqlState('23514')],
  ])('drops query parameters from %s errors', (kind, cause) => {
    const error = translateDatabaseError(
      new DrizzleQueryError('insert ...', ['secret-hash'], cause),
      'insert IAM user',
      'Try later',
    );
    expect(error instanceof AppError).toBe(kind === 'unavailable');
    expect(error.cause).toBe(cause);
    expect(`${error.stack}${String(error.cause)}`).not.toContain('secret-hash');
  });
});
